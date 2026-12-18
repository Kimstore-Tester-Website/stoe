
const Product = require('../models/product')
const Purchase = require('../models/purchase')
const HwidChangePayment = require('../models/hwid_change_payment')

class HwidError extends Error {
    constructor(code, message) {
        super(message)
        this.name = 'HwidError'
        this.code = code
    }
}

function normalizeHwid(value) {
    if (typeof value !== 'string') {
        throw new HwidError('INVALID_HWID', 'Invalid HWID.')
    }

    const normalized = value.trim().toLowerCase()

    if (
        normalized.length < 8 ||
        normalized.length > 256 ||
        !/^[a-z0-9-]+$/.test(normalized)
    ) {
        throw new HwidError('INVALID_HWID', 'Invalid HWID format.')
    }

    return normalized
}

function hasRequiredRole(member, product) {
    if (!member?.roles?.cache || !Array.isArray(product?.buyerRoleIds)) {
        return false
    }

    const requiredRoles = [
        ...new Set(
            product.buyerRoleIds
                .filter(roleId => typeof roleId === 'string')
                .map(roleId => roleId.trim())
                .filter(Boolean)
        ),
    ]

    if (requiredRoles.length === 0) {
        return false
    }

    return requiredRoles.some(roleId =>
        member.roles.cache.has(roleId)
    )
}

async function getScriptProduct(productId) {
    if (typeof productId !== 'string') {
        throw new HwidError('INVALID_PRODUCT', 'Invalid Script Product.')
    }

    const normalizedProductId = productId.trim().toLowerCase()

    if (!normalizedProductId) {
        throw new HwidError('INVALID_PRODUCT', 'Invalid Script Product.')
    }

    const product = await Product.findOne({
        productId: normalizedProductId,
        isScript: true,
    })

    if (!product) {
        throw new HwidError(
            'SCRIPT_NOT_FOUND',
            'Script Product was not found.'
        )
    }

    const configuredRoles = Array.isArray(product.buyerRoleIds)
        ? product.buyerRoleIds.filter(
            roleId => typeof roleId === 'string' && roleId.trim()
        )
        : []

    if (configuredRoles.length === 0) {
        throw new HwidError(
            'ROLE_NOT_CONFIGURED',
            'This Script Product has no configured buyer role.'
        )
    }

    return product
}

function assertBuyerRole(member, product) {
    if (!member) {
        throw new HwidError(
            'MEMBER_NOT_FOUND',
            'Discord member was not found.'
        )
    }

    if (!hasRequiredRole(member, product)) {
        throw new HwidError(
            'MISSING_SCRIPT_ROLE',
            'You do not have the required role for this Script Product.'
        )
    }

    return true
}


async function assertNoUnresolvedManualReview(discordId, productId) {
    const unresolved = await HwidChangePayment.exists({
        discordId: String(discordId),
        productId: String(productId).trim().toLowerCase(),
        applicationStatus: 'manual_review',
        manualReviewResolvedAt: null,
        paymentStatus: { $in: ['pending', 'paid', 'expired', 'failed'] },
    })

    if (unresolved) {
        throw new HwidError(
            'HWID_MANUAL_REVIEW',
            'Your previous HWID Change requires Owner review. Contact the Store Owner before creating another request.'
        )
    }

    return true
}

async function getOriginalPurchase(discordId, productId, session = null) {
    const normalizedDiscordId = String(discordId || '')
    const normalizedProductId = String(productId || '').trim().toLowerCase()

    if (!/^\d{17,20}$/.test(normalizedDiscordId)) {
        throw new HwidError(
            'INVALID_DISCORD_ID',
            'Invalid Discord ID.'
        )
    }

    if (!normalizedProductId) {
        throw new HwidError(
            'INVALID_PRODUCT',
            'Invalid Script Product.'
        )
    }

    let purchaseQuery = Purchase.find({
        discordId: normalizedDiscordId,
        productId: normalizedProductId,
        isScript: true,
        paymentStatus: 'paid',
        fulfillmentStatus: 'delivered',
        deliveredAt: {
            $type: 'date',
        },
    }).select({
            transactionId: 1,
            totalPriceIDR: 1,
            quantity: 1,
            paymentPaidAt: 1,
            deliveredAt: 1,
            createdAt: 1,
        })

    if (session) {
        purchaseQuery = purchaseQuery.session(session)
    }

    const purchases = await purchaseQuery.lean()

    purchases.sort((a, b) => {
        const aTime = new Date(
            a.paymentPaidAt || a.deliveredAt || a.createdAt
        ).getTime()
        const bTime = new Date(
            b.paymentPaidAt || b.deliveredAt || b.createdAt
        ).getTime()

        return aTime - bTime ||
            String(a.transactionId).localeCompare(String(b.transactionId))
    })

    for (const purchase of purchases) {
        const totalPriceIDR = purchase.totalPriceIDR
        const quantity = purchase.quantity

        if (
            !Number.isSafeInteger(totalPriceIDR) ||
            totalPriceIDR <= 0 ||
            !Number.isSafeInteger(quantity) ||
            quantity <= 0 ||
            totalPriceIDR % quantity !== 0
        ) {
            continue
        }

        const priceIDR = totalPriceIDR / quantity

        if (!Number.isSafeInteger(priceIDR) || priceIDR <= 0) {
            continue
        }

        return {
            transactionId: purchase.transactionId,
            priceIDR,
            purchasedAt:
                purchase.paymentPaidAt ||
                purchase.deliveredAt ||
                purchase.createdAt,
        }
    }

    throw new HwidError(
        'ORIGINAL_PURCHASE_NOT_FOUND',
        'No valid paid and delivered script purchase was found.'
    )
}

async function getBuyerScriptContext(discordId, productId, member) {
    const normalizedDiscordId = String(discordId || '')

    if (!/^\d{17,20}$/.test(normalizedDiscordId)) {
        throw new HwidError(
            'INVALID_DISCORD_ID',
            'Invalid Discord ID.'
        )
    }

    const product = await getScriptProduct(productId)

    assertBuyerRole(member, product)

    const originalPurchase = await getOriginalPurchase(
        normalizedDiscordId,
        product.productId
    )

    return {
        discordId: normalizedDiscordId,
        product,
        originalPurchase,
    }
}

function calculateChangePrice(originalPurchasePriceIDR) {
    if (
        !Number.isSafeInteger(originalPurchasePriceIDR) ||
        originalPurchasePriceIDR <= 0
    ) {
        throw new HwidError(
            'INVALID_ORIGINAL_PRICE',
            'Original purchase price is invalid.'
        )
    }

    const price = Math.ceil(originalPurchasePriceIDR * 0.3)

    if (!Number.isSafeInteger(price) || price <= 0) {
        throw new HwidError(
            'INVALID_CHANGE_PRICE',
            'HWID change price is invalid.'
        )
    }

    return price
}

module.exports = {
    HwidError,
    normalizeHwid,
    hasRequiredRole,
    getScriptProduct,
    assertBuyerRole,
    assertNoUnresolvedManualReview,
    getOriginalPurchase,
    getBuyerScriptContext,
    calculateChangePrice,
}
