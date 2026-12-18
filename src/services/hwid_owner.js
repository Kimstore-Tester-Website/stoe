const mongoose = require('mongoose')

const Product = require('../models/product')
const ScriptAccess = require('../models/script_access')
const HwidChangePayment = require('../models/hwid_change_payment')

const {
    HwidError,
    normalizeHwid,
    getOriginalPurchase,
} = require('./hwid')

async function getOwnerScriptProduct(productId) {
    const normalizedProductId = String(productId || '').trim().toLowerCase()

    if (!normalizedProductId) {
        throw new HwidError('INVALID_PRODUCT', 'Invalid Script Product.')
    }

    const product = await Product.findOne({
        productId: normalizedProductId,
        isScript: true,
    })

    if (!product) {
        throw new HwidError('SCRIPT_NOT_FOUND', 'Script Product was not found.')
    }

    return product
}

async function assertNoActiveRequest(discordId, productId, session) {
    let query = HwidChangePayment.findOne({
        discordId,
        productId,
        activeRequestKey: { $type: 'string' },
    }).select({ applicationStatus: 1 })

    if (session) {
        query = query.session(session)
    }

    const active = await query.lean()

    if (active && active.applicationStatus !== 'manual_review') {
        throw new HwidError(
            'ACTIVE_REQUEST_EXISTS',
            'This buyer has an active HWID Change payment. Resolve it before making an Owner change.'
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

    await HwidChangePayment.updateMany(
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
                lastError: 'Owner closed the pending HWID request after manual review.',
            },
        },
        options
    )

    await HwidChangePayment.updateMany(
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

    await HwidChangePayment.updateMany(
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

async function setOwnerHwid({
    discordId,
    productId,
    newHwid,
    action,
    actorId,
}) {
    const normalizedDiscordId = String(discordId || '').trim()

    if (!/^\d{17,20}$/.test(normalizedDiscordId)) {
        throw new HwidError('INVALID_DISCORD_ID', 'Invalid Discord ID.')
    }

    if (!['add', 'change'].includes(action)) {
        throw new HwidError('INVALID_ACTION', 'Invalid Owner HWID action.')
    }

    const normalizedHwid = normalizeHwid(newHwid)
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

            if (action === 'add' && access?.hwidNormalized) {
                throw new HwidError(
                    'HWID_ALREADY_EXISTS',
                    'This buyer already has an active HWID. Use Change instead.'
                )
            }

            if (action === 'change' && !access?.hwidNormalized) {
                throw new HwidError(
                    'HWID_NOT_REGISTERED',
                    'This buyer does not have an active HWID. Use Add instead.'
                )
            }

            if (access?.hwidNormalized === normalizedHwid) {
                throw new HwidError(
                    'SAME_HWID',
                    'The requested HWID is already active.'
                )
            }

            const now = new Date()

            if (access) {
                const updated = await ScriptAccess.findOneAndUpdate(
                    {
                        _id: access._id,
                        discordId: normalizedDiscordId,
                        productId: product.productId,
                        hwidNormalized: action === 'change'
                            ? access.hwidNormalized
                            : null,
                    },
                    {
                        $set: {
                            hwid: normalizedHwid,
                            hwidNormalized: normalizedHwid,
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
                    throw new HwidError(
                        'HWID_STATE_CHANGED',
                        'The buyer HWID changed during this Owner action. Refresh and try again.'
                    )
                }

                outcome = {
                    success: true,
                    action,
                    discordId: normalizedDiscordId,
                    productId: product.productId,
                    oldHwid: access.hwidNormalized || null,
                    newHwid: normalizedHwid,
                }
            } else {
                if (action !== 'add') {
                    throw new HwidError(
                        'HWID_NOT_REGISTERED',
                        'This buyer does not have an HWID record.'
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
                    hwid: normalizedHwid,
                    hwidNormalized: normalizedHwid,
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
                    oldHwid: null,
                    newHwid: normalizedHwid,
                }
            }

            await resolveOwnerManualReview({
                discordId: normalizedDiscordId,
                productId: product.productId,
                actorId,
                resolution: action === 'add'
                    ? 'Owner added the HWID binding'
                    : 'Owner changed the HWID binding',
                session,
            })
        })

        if (!outcome) {
            throw new HwidError(
                'OWNER_HWID_FAILED',
                'Owner HWID action could not be completed.'
            )
        }

        return outcome
    } catch (error) {
        if (error?.code === 11000) {
            throw new HwidError(
                'HWID_ALREADY_REGISTERED',
                'This HWID is already registered to another buyer for this Script Product.'
            )
        }

        throw error
    } finally {
        await session.endSession()
    }
}

async function removeOwnerHwid({
    discordId,
    productId,
    actorId,
}) {
    const normalizedDiscordId = String(discordId || '').trim()

    if (!/^\d{17,20}$/.test(normalizedDiscordId)) {
        throw new HwidError('INVALID_DISCORD_ID', 'Invalid Discord ID.')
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
                hwidNormalized: { $type: 'string' },
            }).session(session).lean()

            if (!existing) {
                throw new HwidError(
                    'HWID_NOT_REGISTERED',
                    'No active HWID exists for this buyer and Script Product.'
                )
            }

            const removed = await ScriptAccess.findOneAndUpdate(
                {
                    _id: existing._id,
                    discordId: normalizedDiscordId,
                    productId: product.productId,
                    hwidNormalized: existing.hwidNormalized,
                },
                {
                    $set: {
                        hwid: null,
                        hwidNormalized: null,
                        updatedAt: new Date(),
                    },
                },
                {
                    new: true,
                    session,
                }
            )

            if (!removed) {
                throw new HwidError(
                    'HWID_NOT_REGISTERED',
                    'The active HWID changed before removal could be completed.'
                )
            }

            await resolveOwnerManualReview({
                discordId: normalizedDiscordId,
                productId: product.productId,
                actorId,
                resolution: 'Owner removed the HWID binding',
                session,
            })

            outcome = {
                success: true,
                action: 'remove',
                discordId: normalizedDiscordId,
                productId: product.productId,
                oldHwid: existing.hwidNormalized,
            }
        })

        if (!outcome) {
            throw new HwidError(
                'OWNER_HWID_FAILED',
                'Owner HWID removal could not be completed.'
            )
        }

        return outcome
    } finally {
        await session.endSession()
    }
}

module.exports = {
    setOwnerHwid,
    removeOwnerHwid,
}
