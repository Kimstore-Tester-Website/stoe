
const mongoose = require('mongoose')

const User = require('../models/user')
const BalanceTransaction = require('../models/balance_transaction')
const ScriptAccess = require('../models/script_access')
const HwidChangePayment = require('../models/hwid_change_payment')
const settings = require('./settings')
const { idrToWL } = require('./currency')

const {
    HwidError,
    normalizeHwid,
    getScriptProduct,
    assertBuyerRole,
    calculateChangePrice,
    assertNoUnresolvedManualReview,
} = require('./hwid')

async function changeHwidWithLock({
    discordId,
    productId,
    member,
    newHwid,
    interactionId,
}) {
    const normalizedDiscordId = String(discordId || '')
    const normalizedInteractionId = String(interactionId || '')

    if (!/^\d{17,20}$/.test(normalizedDiscordId)) {
        throw new HwidError('INVALID_DISCORD_ID', 'Invalid Discord ID.')
    }

    if (!/^\d{17,20}$/.test(normalizedInteractionId)) {
        throw new HwidError('INVALID_REQUEST_ID', 'Invalid request ID.')
    }

    const normalizedHwid = normalizeHwid(newHwid)
    const product = await getScriptProduct(productId)

    assertBuyerRole(member, product)
    await assertNoUnresolvedManualReview(normalizedDiscordId, product.productId)

    const access = await ScriptAccess.findOne({
        discordId: normalizedDiscordId,
        productId: product.productId,
        hwidNormalized: { $type: 'string' },
    }).lean()

    if (!access) {
        throw new HwidError(
            'HWID_NOT_REGISTERED',
            'No active HWID is registered for this Script Product.'
        )
    }

    if (access.hwidNormalized === normalizedHwid) {
        throw new HwidError(
            'SAME_HWID',
            'The new HWID is identical to the current HWID.'
        )
    }

    const changePriceIDR = calculateChangePrice(
        access.originalPurchasePriceIDR
    )   

    const buyRateDL = settings.getSync('gtid_buy_rate_dl', 0)
    const changePriceWL = idrToWL(changePriceIDR, buyRateDL)    

    if (!Number.isSafeInteger(changePriceWL) || changePriceWL <= 0) {
        throw new HwidError(
            'RATE_UNAVAILABLE',
            'The store exchange rate is unavailable. Please contact the Store Owner.'
        )
    }

    const transactionId = `HWID-${normalizedInteractionId}`
    const activeRequestKey = `${normalizedDiscordId}:${product.productId}`
    const now = new Date()

    const session = await mongoose.startSession()
    let request = null

    try {
        try {
            [request] = await HwidChangePayment.create([{
                transactionId,
                discordId: normalizedDiscordId,
                productId: product.productId,
                oldHwidNormalized: access.hwidNormalized,
                newHwidNormalized: normalizedHwid,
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
                throw new HwidError(
                    'ACTIVE_REQUEST_EXISTS',
                    'An HWID Change request is already active or this request was already processed.'
                )
            }

            throw error
        }

        let outcome = null

        await session.withTransaction(async () => {
            outcome = null

            const claimedRequest = await HwidChangePayment.findOne({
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
                            type: 'hwid_change',
                            amount: changePriceWL,
                            description: `HWID Change: ${product.productId}`,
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
                type: 'hwid_change',
                amount: changePriceWL,
                description: `HWID Change: ${product.productId}`,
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
                    hwidNormalized: access.hwidNormalized,
                },
                {
                    $set: {
                        hwid: normalizedHwid,
                        hwidNormalized: normalizedHwid,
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
                throw new HwidError(
                    'HWID_UPDATE_CONFLICT',
                    'The HWID changed during this request.'
                )
            }

            const completed = await HwidChangePayment.updateOne(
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
                throw new HwidError(
                    'REQUEST_COMPLETION_FAILED',
                    'Unable to complete the HWID Change request.'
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
            const errorCode = outcome?.error || 'HWID_CHANGE_FAILED'

            const messages = {
                REQUEST_NOT_AVAILABLE:
                    'This request is no longer available.',
                INSUFFICIENT_BALANCE:
                    'Your balance is insufficient.',
                USER_NOT_FOUND:
                    'Your store account was not found.',
            }

            await HwidChangePayment.updateOne(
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

            throw new HwidError(
                errorCode,
                messages[errorCode] ||
                    'HWID Change could not be completed.'
            )
        }

        return outcome
    } catch (error) {
        if (
            error instanceof HwidError &&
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
            const isHwidDuplicate =
                error?.code === 11000 &&
                error?.keyPattern?.productId === 1 &&
                error?.keyPattern?.hwidNormalized === 1

            if (isHwidDuplicate) {
                await HwidChangePayment.updateOne(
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
                            lastError: 'HWID_ALREADY_REGISTERED',
                            updatedAt: new Date(),
                        },
                    }
                )

                throw new HwidError(
                    'HWID_ALREADY_REGISTERED',
                    'This HWID is already registered for this Script Product.'
                )
            }

            await HwidChangePayment.updateOne(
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
    changeHwidWithLock,
}
