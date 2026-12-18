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

async function assertNoActiveRequest(discordId, productId) {
    const active = await HwidChangePayment.findOne({
        discordId,
        productId,
        activeRequestKey: { $type: 'string' },
    }).select({ applicationStatus: 1 }).lean()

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
}) {
    await HwidChangePayment.updateMany(
        {
            discordId,
            productId,
            applicationStatus: 'manual_review',
            activeRequestKey: { $type: 'string' },
            $or: [
                { paymentMethod: 'lock' },
                { paymentMethod: 'qris', paymentStatus: 'paid' },
            ],
        },
        {
            $set: {
                activeRequestKey: null,
                manualReviewResolvedAt: new Date(),
                manualReviewResolvedBy: String(actorId || ''),
                manualReviewResolution: String(resolution || 'Owner reviewed').slice(0, 300),
                updatedAt: new Date(),
            },
        }
    )
}

async function setOwnerHwid({
    discordId,
    productId,
    newHwid,
    action,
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

    await assertNoActiveRequest(normalizedDiscordId, product.productId)

    const access = await ScriptAccess.findOne({
        discordId: normalizedDiscordId,
        productId: product.productId,
    })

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

    try {
        if (access) {
            const filter = {
                _id: access._id,
                discordId: normalizedDiscordId,
                productId: product.productId,
                hwidNormalized: action === 'change'
                    ? access.hwidNormalized
                    : null,
            }

            const updated = await ScriptAccess.findOneAndUpdate(
                filter,
                {
                    $set: {
                        hwid: normalizedHwid,
                        hwidNormalized: normalizedHwid,
                        boundAt: access.boundAt || new Date(),
                        lastChangedAt: action === 'change' ? new Date() : access.lastChangedAt,
                        updatedAt: new Date(),
                    },
                },
                { new: true }
            )

            if (!updated) {
                throw new HwidError(
                    'HWID_STATE_CHANGED',
                    'The buyer HWID changed during this Owner action. Refresh and try again.'
                )
            }

            return {
                success: true,
                action,
                discordId: normalizedDiscordId,
                productId: product.productId,
                oldHwid: access.hwidNormalized || null,
                newHwid: normalizedHwid,
            }
        }

        if (action !== 'add') {
            throw new HwidError(
                'HWID_NOT_REGISTERED',
                'This buyer does not have an HWID record.'
            )
        }

        const originalPurchase = await getOriginalPurchase(
            normalizedDiscordId,
            product.productId
        )

        const now = new Date()

        await ScriptAccess.create({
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
        })

        return {
            success: true,
            action: 'add',
            discordId: normalizedDiscordId,
            productId: product.productId,
            oldHwid: null,
            newHwid: normalizedHwid,
        }
    } catch (error) {
        if (error?.code === 11000) {
            throw new HwidError(
                'HWID_ALREADY_REGISTERED',
                'This HWID is already registered to another buyer for this Script Product.'
            )
        }

        throw error
    }
}

async function removeOwnerHwid({ discordId, productId }) {
    const normalizedDiscordId = String(discordId || '').trim()

    if (!/^\d{17,20}$/.test(normalizedDiscordId)) {
        throw new HwidError('INVALID_DISCORD_ID', 'Invalid Discord ID.')
    }

    const product = await getOwnerScriptProduct(productId)

    await assertNoActiveRequest(normalizedDiscordId, product.productId)

    const existing = await ScriptAccess.findOne({
        discordId: normalizedDiscordId,
        productId: product.productId,
        hwidNormalized: { $type: 'string' },
    }).lean()

    if (!existing) {
        throw new HwidError(
            'HWID_NOT_REGISTERED',
            'No active HWID exists for this buyer and Script Product.'
        )
    }

    const access = await ScriptAccess.findOneAndUpdate(
        {
            _id: existing._id,
            discordId: normalizedDiscordId,
            productId: product.productId,
            hwidNormalized: { $type: 'string' },
        },
        {
            $set: {
                hwid: null,
                hwidNormalized: null,
                updatedAt: new Date(),
            },
        },
        { new: true }
    )

    if (!access) {
        throw new HwidError(
            'HWID_NOT_REGISTERED',
            'No active HWID exists for this buyer and Script Product.'
        )
    }

    return {
        success: true,
        action: 'remove',
        discordId: normalizedDiscordId,
        productId: product.productId,
        oldHwid: existing.hwidNormalized,
    }
}

module.exports = {
    setOwnerHwid,
    removeOwnerHwid,
    resolveOwnerManualReview,
}
