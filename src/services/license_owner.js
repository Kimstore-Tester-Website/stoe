const mongoose = require('mongoose')

const Product = require('../models/product')
const ScriptAccess = require('../models/script_access')
const LicenseTransferPayment = require('../models/license_transfer_payment')

const {
    LicenseError,
    normalizeLicenseIdentity,
    getOriginalPurchase,
} = require('./license')

async function getOwnerScriptProduct(productId) {
    const normalizedProductId = String(productId || '').trim().toLowerCase()

    if (!normalizedProductId) {
        throw new LicenseError('INVALID_PRODUCT', 'Invalid Script Product.')
    }

    const product = await Product.findOne({
        productId: normalizedProductId,
        isScript: true,
    })

    if (!product) {
        throw new LicenseError('SCRIPT_NOT_FOUND', 'Script Product was not found.')
    }

    return product
}

async function assertNoActiveRequest(discordId, productId, session) {
    let query = LicenseTransferPayment.findOne({
        discordId,
        productId,
        activeRequestKey: { $type: 'string' },
    }).select({ applicationStatus: 1 })

    if (session) {
        query = query.session(session)
    }

    const active = await query.lean()

    if (active && active.applicationStatus !== 'manual_review') {
        throw new LicenseError(
            'ACTIVE_REQUEST_EXISTS',
            'This buyer has an active License Identity Change payment. Resolve it before making an Owner change.'
        )
    }
}

async function resolveOwnerManualReview({
    discordId,
    productId,
    actorId,
    resolution,
    session,
}) {
    const options = session ? { session } : {}
    const now = new Date()
    const commonSet = {
        activeRequestKey: null,
        manualReviewResolvedAt: now,
        manualReviewResolvedBy: String(actorId || ''),
        manualReviewResolution: String(resolution || 'Owner reviewed').slice(0, 300),
        updatedAt: now,
    }

    await LicenseTransferPayment.updateMany(
        {
            discordId,
            productId,
            applicationStatus: 'manual_review',
            paymentMethod: { $in: ['lock', 'qris'] },
            paymentStatus: 'pending',
        },
        {
            $set: {
                ...commonSet,
                paymentStatus: 'failed',
                applicationStatus: 'failed',
                lastError: 'Owner closed the pending LICENSE request after manual review.',
            },
        },
        options
    )

    await LicenseTransferPayment.updateMany(
        {
            discordId,
            productId,
            applicationStatus: 'manual_review',
            paymentMethod: { $in: ['lock', 'qris'] },
            paymentStatus: { $in: ['expired', 'failed'] },
        },
        {
            $set: {
                ...commonSet,
                applicationStatus: 'failed',
            },
        },
        options
    )

    await LicenseTransferPayment.updateMany(
        {
            discordId,
            productId,
            applicationStatus: 'manual_review',
            paymentMethod: { $in: ['lock', 'qris'] },
            paymentStatus: 'paid',
        },
        {
            $set: commonSet,
        },
        options
    )
}

async function setOwnerLicense({
    discordId,
    productId,
    newLicenseIdentity,
    action,
    actorId,
}) {
    const normalizedDiscordId = String(discordId || '').trim()

    if (!/^\d{17,20}$/.test(normalizedDiscordId)) {
        throw new LicenseError('INVALID_DISCORD_ID', 'Invalid Discord ID.')
    }

    if (!['add', 'change'].includes(action)) {
        throw new LicenseError('INVALID_ACTION', 'Invalid Owner License Identity action.')
    }

    const normalizedLicense = normalizeLicenseIdentity(newLicenseIdentity)
    const product = await getOwnerScriptProduct(productId)
    const session = await mongoose.startSession()
    let outcome = null

    try {
        await session.withTransaction(async () => {
            outcome = null

            await assertNoActiveRequest(
                normalizedDiscordId,
                product.productId,
                session
            )

            const access = await ScriptAccess.findOne({
                discordId: normalizedDiscordId,
                productId: product.productId,
            }).session(session)

            if (action === 'add' && access?.licenseIdentity) {
                throw new LicenseError(
                    'LICENSE_ALREADY_EXISTS',
                    'This buyer already has an active License Identity. Use Change instead.'
                )
            }

            if (action === 'change' && !access?.licenseIdentity) {
                throw new LicenseError(
                    'LICENSE_NOT_REGISTERED',
                    'This buyer does not have an active License Identity. Use Add instead.'
                )
            }

            if (access?.licenseIdentity === normalizedLicense) {
                throw new LicenseError(
                    'SAME_LICENSE',
                    'The requested LICENSE is already active.'
                )
            }

            const now = new Date()

            if (access) {
                const updated = await ScriptAccess.findOneAndUpdate(
                    {
                        _id: access._id,
                        discordId: normalizedDiscordId,
                        productId: product.productId,
                        licenseIdentity: action === 'change'
                            ? access.licenseIdentity
                            : null,
                    },
                    {
                        $set: {
                            licenseIdentity: normalizedLicense,
                            licenseIdentity: normalizedLicense,
                            boundAt: access.boundAt || now,
                            lastChangedAt: action === 'change'
                                ? now
                                : access.lastChangedAt || null,
                            updatedAt: now,
                        },
                    },
                    {
                        new: true,
                        session,
                    }
                )

                if (!updated) {
                    throw new LicenseError(
                        'LICENSE_STATE_CHANGED',
                        'The buyer LICENSE changed during this Owner action. Refresh and try again.'
                    )
                }

                outcome = {
                    success: true,
                    action,
                    discordId: normalizedDiscordId,
                    productId: product.productId,
                    oldLicenseIdentity: access.licenseIdentity || null,
                    newLicenseIdentity: normalizedLicense,
                }
            } else {
                if (action !== 'add') {
                    throw new LicenseError(
                        'LICENSE_NOT_REGISTERED',
                        'This buyer does not have a License Identity record.'
                    )
                }

                const originalPurchase = await getOriginalPurchase(
                    normalizedDiscordId,
                    product.productId,
                    session
                )

                await ScriptAccess.create([{
                    discordId: normalizedDiscordId,
                    productId: product.productId,
                    licenseIdentity: normalizedLicense,
                    licenseIdentity: normalizedLicense,
                    originalPurchasePriceIDR: originalPurchase.priceIDR,
                    originalPurchaseTransactionId: originalPurchase.transactionId,
                    originalPurchaseAt: originalPurchase.purchasedAt,
                    boundAt: now,
                    lastChangedAt: null,
                    createdAt: now,
                    updatedAt: now,
                }], { session })

                outcome = {
                    success: true,
                    action: 'add',
                    discordId: normalizedDiscordId,
                    productId: product.productId,
                    oldLicenseIdentity: null,
                    newLicenseIdentity: normalizedLicense,
                }
            }

            await resolveOwnerManualReview({
                discordId: normalizedDiscordId,
                productId: product.productId,
                actorId,
                resolution: action === 'add'
                    ? 'Owner added the License Identity binding'
                    : 'Owner changed the License Identity binding',
                session,
            })
        })

        if (!outcome) {
            throw new LicenseError(
                'OWNER_LICENSE_FAILED',
                'Owner License Identity action could not be completed.'
            )
        }

        return outcome
    } catch (error) {
        if (error?.code === 11000) {
            throw new LicenseError(
                'LICENSE_ALREADY_REGISTERED',
                'This LICENSE is already registered to another buyer for this Script Product.'
            )
        }

        throw error
    } finally {
        await session.endSession()
    }
}

async function removeOwnerLicense({
    discordId,
    productId,
    actorId,
}) {
    const normalizedDiscordId = String(discordId || '').trim()

    if (!/^\d{17,20}$/.test(normalizedDiscordId)) {
        throw new LicenseError('INVALID_DISCORD_ID', 'Invalid Discord ID.')
    }

    const product = await getOwnerScriptProduct(productId)
    const session = await mongoose.startSession()
    let outcome = null

    try {
        await session.withTransaction(async () => {
            outcome = null

            await assertNoActiveRequest(
                normalizedDiscordId,
                product.productId,
                session
            )

            const existing = await ScriptAccess.findOne({
                discordId: normalizedDiscordId,
                productId: product.productId,
                licenseIdentity: { $type: 'string' },
            }).session(session).lean()

            if (!existing) {
                throw new LicenseError(
                    'LICENSE_NOT_REGISTERED',
                    'No active License Identity exists for this buyer and Script Product.'
                )
            }

            const removed = await ScriptAccess.findOneAndUpdate(
                {
                    _id: existing._id,
                    discordId: normalizedDiscordId,
                    productId: product.productId,
                    licenseIdentity: existing.licenseIdentity,
                },
                {
                    $set: {
                        licenseIdentity: null,
                        licenseIdentity: null,
                        updatedAt: new Date(),
                    },
                },
                {
                    new: true,
                    session,
                }
            )

            if (!removed) {
                throw new LicenseError(
                    'LICENSE_NOT_REGISTERED',
                    'The active License Identity changed before removal could be completed.'
                )
            }

            await resolveOwnerManualReview({
                discordId: normalizedDiscordId,
                productId: product.productId,
                actorId,
                resolution: 'Owner removed the License Identity binding',
                session,
            })

            outcome = {
                success: true,
                action: 'remove',
                discordId: normalizedDiscordId,
                productId: product.productId,
                oldLicenseIdentity: existing.licenseIdentity,
            }
        })

        if (!outcome) {
            throw new LicenseError(
                'OWNER_LICENSE_FAILED',
                'Owner License Identity removal could not be completed.'
            )
        }

        return outcome
    } finally {
        await session.endSession()
    }
}

module.exports = {
    setOwnerLicense,
    removeOwnerLicense,
}
