
const mongoose = require('mongoose')

const User = require('../models/user')
const BalanceTransaction = require('../models/balance_transaction')
const ScriptAccess = require('../models/script_access')
const LicenseTransferPayment = require('../models/license_transfer_payment')
const settings = require('./settings')
const { idrToWL } = require('./currency')

const {
    LicenseError,
    normalizeLicenseIdentity,
    getScriptProduct,
    assertBuyerRole,
    calculateChangePrice,
    assertNoUnresolvedManualReview,
} = require('./license')

async function changeLicenseWithLock({
    discordId,
    productId,
    member,
    newLicenseIdentity,
    interactionId,
}) {
    const normalizedDiscordId = String(discordId || '')
    const normalizedInteractionId = String(interactionId || '')

    if (!/^\d{17,20}$/.test(normalizedDiscordId)) {
        throw new LicenseError('INVALID_DISCORD_ID', 'Invalid Discord ID.')
    }

    if (!/^\d{17,20}$/.test(normalizedInteractionId)) {
        throw new LicenseError('INVALID_REQUEST_ID', 'Invalid request ID.')
    }

    const normalizedLicense = normalizeLicenseIdentity(newLicenseIdentity)
    const product = await getScriptProduct(productId)

    assertBuyerRole(member, product)
    await assertNoUnresolvedManualReview(normalizedDiscordId, product.productId)

    const access = await ScriptAccess.findOne({
        discordId: normalizedDiscordId,
        productId: product.productId,
        licenseIdentity: { $type: 'string' },
    }).lean()

    if (!access) {
        throw new LicenseError(
            'LICENSE_NOT_REGISTERED',
            'No active LICENSE is registered for this Script Product.'
        )
    }

    if (access.licenseIdentity === normalizedLicense) {
        throw new LicenseError(
            'SAME_LICENSE',
            'The new LICENSE is identical to the current LICENSE.'
        )
    }

    const changePriceIDR = calculateChangePrice(
        access.originalPurchasePriceIDR
    )   

    const buyRateDL = settings.getSync('gtid_buy_rate_dl', 0)
    const changePriceWL = idrToWL(changePriceIDR, buyRateDL)    

    if (!Number.isSafeInteger(changePriceWL) || changePriceWL <= 0) {
        throw new LicenseError(
            'RATE_UNAVAILABLE',
            'The store exchange rate is unavailable. Please contact the Store Owner.'
        )
    }

    const transactionId = `LICENSE-${normalizedInteractionId}`
    const activeRequestKey = `${normalizedDiscordId}:${product.productId}`
    const now = new Date()

    const session = await mongoose.startSession()
    let request = null

    try {
        try {
            [request] = await LicenseTransferPayment.create([{
                transactionId,
                discordId: normalizedDiscordId,
                productId: product.productId,
                oldLicenseIdentity: access.licenseIdentity,
                newLicenseIdentity: normalizedLicense,
                originalPurchasePriceIDR:
                    access.originalPurchasePriceIDR,
                taxRate: 0.3,
                changePriceIDR,
                paymentMethod: 'lock',
                paymentStatus: 'pending',
                applicationStatus: 'pending',
                activeRequestKey,
            }])
        } catch (error) {
            if (error?.code === 11000) {
                throw new LicenseError(
                    'ACTIVE_REQUEST_EXISTS',
                    'An License Identity change request is already active or this request was already processed.'
                )
            }

            throw error
        }

        let outcome = null

        await session.withTransaction(async () => {
            outcome = null

            const claimedRequest = await LicenseTransferPayment.findOne({
                _id: request._id,
                transactionId,
                activeRequestKey,
                paymentStatus: 'pending',
                applicationStatus: 'pending',
            }).session(session)

            if (!claimedRequest) {
                outcome = {
                    error: 'REQUEST_NOT_AVAILABLE',
                }
                return
            }

            const user = await User.findOneAndUpdate(
                {
                    discordId: normalizedDiscordId,
                    balance: { $gte: changePriceWL },
                    'transactions.transactionId': {
                        $ne: transactionId,
                    },
                },
                {
                    $inc: {
                        balance: -changePriceWL,
                        totalSpent: changePriceWL,
                    },
                    $push: {
                        transactions: {
                            type: 'license_change',
                            amount: changePriceWL,
                            description: `License Identity change: ${product.productId}`,
                            transactionId,
                            productId: product.productId,
                            date: now,
                        },
                    },
                },
                {
                    new: true,
                    session,
                }
            )

            if (!user) {
                const existingUser = await User.findOne({
                    discordId: normalizedDiscordId,
                }).session(session)

                outcome = {
                    error: existingUser
                        ? 'INSUFFICIENT_BALANCE'
                        : 'USER_NOT_FOUND',
                }
                return
            }

            await BalanceTransaction.create([{
                transactionId,
                discordId: normalizedDiscordId,
                type: 'license_change',
                amount: changePriceWL,
                description: `License Identity change: ${product.productId}`,
                productId: product.productId,
                date: now,
                legacy: false,
            }], {
                session,
            })

            const updatedAccess = await ScriptAccess.findOneAndUpdate(
                {
                    _id: access._id,
                    discordId: normalizedDiscordId,
                    productId: product.productId,
                    licenseIdentity: access.licenseIdentity,
                },
                {
                    $set: {
                        licenseIdentity: normalizedLicense,
                        licenseIdentity: normalizedLicense,
                        lastChangedAt: now,
                        updatedAt: now,
                    },
                },
                {
                    new: true,
                    session,
                }
            )

            if (!updatedAccess) {
                throw new LicenseError(
                    'LICENSE_UPDATE_CONFLICT',
                    'The LICENSE changed during this request.'
                )
            }

            const completed = await LicenseTransferPayment.updateOne(
                {
                    _id: request._id,
                    paymentStatus: 'pending',
                    applicationStatus: 'pending',
                    activeRequestKey,
                },
                {
                    $set: {
                        paymentStatus: 'paid',
                        applicationStatus: 'applied',
                        paidAt: now,
                        appliedAt: now,
                        balanceTransactionId: transactionId,
                        activeRequestKey: null,
                        updatedAt: now,
                    },
                },
                {
                    session,
                }
            )

            if (completed.modifiedCount !== 1) {
                throw new LicenseError(
                    'REQUEST_COMPLETION_FAILED',
                    'Unable to complete the License Identity change request.'
                )
            }

            outcome = {
                success: true,
                transactionId,
                discordId: normalizedDiscordId,
                productId: product.productId,
                changePriceIDR,
                balance: user.balance,
                changedAt: now,
            }
        })

        if (!outcome || outcome.error) {
            const errorCode = outcome?.error || 'LICENSE_CHANGE_FAILED'

            const messages = {
                REQUEST_NOT_AVAILABLE:
                    'This request is no longer available.',
                INSUFFICIENT_BALANCE:
                    'Your balance is insufficient.',
                USER_NOT_FOUND:
                    'Your store account was not found.',
            }

            await LicenseTransferPayment.updateOne(
                {
                    _id: request._id,
                    paymentStatus: 'pending',
                    applicationStatus: 'pending',
                    activeRequestKey,
                },
                {
                    $set: {
                        paymentStatus: 'failed',
                        applicationStatus: 'failed',
                        activeRequestKey: null,
                        lastError: errorCode,
                        updatedAt: new Date(),
                    },
                }
            )

            throw new LicenseError(
                errorCode,
                messages[errorCode] ||
                    'License Identity change could not be completed.'
            )
        }

        return outcome
    } catch (error) {
        if (
            error instanceof LicenseError &&
            [
                'ACTIVE_REQUEST_EXISTS',
                'INSUFFICIENT_BALANCE',
                'USER_NOT_FOUND',
                'REQUEST_NOT_AVAILABLE',
            ].includes(error.code)
        ) {
            throw error
        }

        if (request) {
            const isLicenseDuplicate =
                error?.code === 11000 &&
                error?.keyPattern?.productId === 1 &&
                error?.keyPattern?.licenseIdentity === 1

            if (isLicenseDuplicate) {
                await LicenseTransferPayment.updateOne(
                    {
                        _id: request._id,
                        paymentStatus: 'pending',
                        applicationStatus: 'pending',
                        activeRequestKey,
                    },
                    {
                        $set: {
                            paymentStatus: 'failed',
                            applicationStatus: 'failed',
                            activeRequestKey: null,
                            lastError: 'LICENSE_ALREADY_REGISTERED',
                            updatedAt: new Date(),
                        },
                    }
                )

                throw new LicenseError(
                    'LICENSE_ALREADY_REGISTERED',
                    'This LICENSE is already registered for this Script Product.'
                )
            }

            await LicenseTransferPayment.updateOne(
                {
                    _id: request._id,
                    paymentStatus: 'pending',
                    applicationStatus: 'pending',
                    activeRequestKey,
                },
                {
                    $set: {
                        applicationStatus: 'manual_review',
                        lastError: String(
                            error.message || error
                        ).slice(0, 1000),
                        updatedAt: new Date(),
                    },
                }
            ).catch(() => {})
        }

        throw error
    } finally {
        await session.endSession()
    }
}

module.exports = {
    changeLicenseWithLock,
}
