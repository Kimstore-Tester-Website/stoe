const User = require('../models/user')
const Product = require('../models/product')
const Purchase = require('../models/purchase')
const mongoose = require('mongoose')
const BalanceTransaction = require('../models/balance_transaction')
const settings = require('./settings')
const { idrToWL } = require('./currency')

function escapeRegExp(input) {
    return String(input == null ? '' : input).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function sanitizeQuantity(quantity) {
    const q = Number(quantity)
    if (!Number.isSafeInteger(q) || q < 1) return null
    return q
}

async function getOrCreateUser(discordId, discordTag) {
    try {
        const user = await User.findOneAndUpdate(
            { discordId },
            {
                $set: {
                    discordTag
                }
            },
            {
                new: true,
                upsert: true,
                setDefaultsOnInsert: true,
                runValidators: true
            }
        )

        return user

    } catch (error) {
        if (error.code !== 11000) {
            throw error
        }

        const user = await User.findOneAndUpdate(
            { discordId },
            {
                $set: {
                    discordTag
                }
            },
            {
                new: true,
                runValidators: true
            }
        )

        if (!user) {
            throw error
        }

        return user
    }
}

async function addBalance(
    discordId,
    amount,
    description = 'Admin Add',
    transactionId
) {
    if (
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        typeof transactionId !== 'string' ||
        !transactionId
    ) {
        return { error: 'invalid_transaction' }
    }

    const session = await mongoose.startSession()
    let result = null

    try {
        await session.withTransaction(async () => {
            const duplicate = await BalanceTransaction.findOne({
                transactionId,
            }).session(session)

            if (duplicate) {
                result = { error: 'duplicate' }
                return
            }

            const user = await User.findOneAndUpdate(
                {
                    discordId,
                    balance: { $lte: Number.MAX_SAFE_INTEGER - amount },
                    'transactions.transactionId': { $ne: transactionId },
                },
                {
                    $inc: { balance: amount },
                },
                {
                    new: true,
                    session,
                }
            )

            if (!user) {
                const existing = await User.findOne({ discordId }).session(session)

                if (!existing) {
                    result = { error: 'user_not_found' }
                    return
                }

                if (existing.transactions.some(
                    tx => tx.transactionId === transactionId
                )) {
                    result = { error: 'duplicate' }
                    return
                }

                result = { error: 'balance_limit' }
                return
            }

            await BalanceTransaction.create([{
                transactionId,
                discordId,
                type: 'admin_add',
                amount,
                description,
                date: new Date(),
                legacy: false,
            }], { session })

            result = user
        })

        return result
    } catch (error) {
        if (error.code === 11000) {
            return { error: 'duplicate' }
        }

        throw error
    } finally {
        await session.endSession()
    }
}

async function removeBalance(
    discordId,
    amount,
    description = 'Admin Remove',
    transactionId
) {
    if (
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        typeof transactionId !== 'string' ||
        !transactionId
    ) {
        return { error: 'invalid_transaction' }
    }

    const session = await mongoose.startSession()
    let result = null

    try {
        await session.withTransaction(async () => {
            const duplicate = await BalanceTransaction.findOne({
                transactionId,
            }).session(session)

            if (duplicate) {
                result = { error: 'duplicate' }
                return
            }

            const user = await User.findOneAndUpdate(
                {
                    discordId,
                    balance: { $gte: amount },
                    'transactions.transactionId': { $ne: transactionId },
                },
                {
                    $inc: { balance: -amount },
                },
                {
                    new: true,
                    session,
                }
            )

            if (!user) {
                const existing = await User.findOne({ discordId }).session(session)

                if (!existing) {
                    result = { error: 'user_not_found' }
                    return
                }

                if (existing.transactions.some(
                    tx => tx.transactionId === transactionId
                )) {
                    result = { error: 'duplicate' }
                    return
                }

                if (existing.balance < amount) {
                    result = { error: 'insufficient' }
                    return
                }

                result = { error: 'transaction_failed' }
                return
            }

            await BalanceTransaction.create([{
                transactionId,
                discordId,
                type: 'admin_remove',
                amount,
                description,
                date: new Date(),
                legacy: false,
            }], { session })

            result = user
        })

        return result
    } catch (error) {
        if (error.code === 11000) {
            return { error: 'duplicate' }
        }

        throw error
    } finally {
        await session.endSession()
    }
}

async function setGrowId(discordId, growId) {
    if (
        typeof growId !== 'string' ||
        !growId.trim()
    ) {
        return { error: 'invalid_growid' }
    }

    const originalGrowId = growId.trim()
    const normalizedGrowId = originalGrowId.toLowerCase()

    try {
        const user = await User.findOneAndUpdate(
            { discordId },
            {
                $set: {
                    growId: originalGrowId,
                    growIdNormalized: normalizedGrowId
                }
            },
            {
                new: true,
                runValidators: true
            }
        )

        if (!user) {
            return { error: 'user_not_found' }
        }

        return user

    } catch (error) {
        if (error.code === 11000) {
            return { error: 'growid_taken' }
        }

        throw error
    }
}

async function purchaseProduct(
    discordId,
    productId,
    quantity = 1,
    transactionId
) {
    quantity = sanitizeQuantity(quantity)

    if (quantity === null) {
        return { error: 'invalid_quantity' }
    }

    if (
        typeof transactionId !== 'string' ||
        !/^\d{17,20}$/.test(transactionId)
    ) {
        return { error: 'invalid_transaction' }
    }

    const buyRateDL = settings.getSync('gtid_buy_rate_dl', 0)

    if (
        !Number.isSafeInteger(buyRateDL) ||
        buyRateDL <= 0
    ) {
        return { error: 'rate_unavailable' }
    }

    const dbSession = await mongoose.startSession()
    let outcome

    try {
        await dbSession.withTransaction(async () => {
            outcome = undefined

            const duplicate = await BalanceTransaction.findOne({
                transactionId,
            }).session(dbSession)

            if (duplicate) {
                outcome = { error: 'duplicate' }
                return
            }

            const user = await User.findOne({
                discordId,
            }).session(dbSession)

            if (!user) {
                outcome = { error: 'user_not_found' }
                return
            }

            const existingTransaction = user.transactions.some(
                tx => tx.transactionId === transactionId
            )

            if (existingTransaction) {
                outcome = { error: 'duplicate' }
                return
            }

            if (!user.growId) {
                outcome = { error: 'no_growid' }
                return
            }

            const product = await Product.findOne({
                productId,
                active: true,
            }).session(dbSession)

            if (
                !product ||
                !Number.isSafeInteger(product.priceIDR) ||
                product.priceIDR <= 0
            ) {
                outcome = { error: 'product_not_found' }
                return
            }           

            const unitPriceWL = idrToWL(
                product.priceIDR,
                buyRateDL
            )           

            if (
                !Number.isSafeInteger(unitPriceWL) ||
                unitPriceWL <= 0
            ) {
                outcome = { error: 'invalid_price' }
                return
            }           

            const totalPrice = unitPriceWL * quantity
            const totalPriceIDR = product.priceIDR * quantity           

            if (
                !Number.isSafeInteger(totalPrice) ||
                totalPrice <= 0
            ) {
                outcome = { error: 'invalid_total' }
                return
            }           

            if (
                !Number.isSafeInteger(totalPriceIDR) ||
                totalPriceIDR <= 0
            ) {
                outcome = { error: 'invalid_total_idr' }
                return
            }

            const paid = await User.findOneAndUpdate(
                {
                    _id: user._id,
                    balance: { $gte: totalPrice },
                    'transactions.transactionId': {
                        $ne: transactionId,
                    },
                },
                {
                    $inc: {
                        balance: -totalPrice,
                        totalSpent: totalPrice,
                    },
                },
                {
                    new: true,
                    session: dbSession,
                }
            )

            if (!paid) {
                const freshUser = await User.findById(user._id)
                    .select('balance transactions.transactionId')
                    .session(dbSession)

                const duplicate = freshUser?.transactions.some(
                    tx => tx.transactionId === transactionId
                )

                if (duplicate) {
                    outcome = { error: 'duplicate' }
                    return
                }

                outcome = {
                    error: 'insufficient_balance',
                    needed: totalPrice,
                    have: freshUser
                        ? freshUser.balance
                        : user.balance,
                }

                return
            }

            await BalanceTransaction.create(
                [{
                    transactionId,
                    discordId,
                    type: 'purchase',
                    amount: totalPrice,
                    description: `Buy ${quantity}x ${product.name}`,
                    productId: product.productId,
                    date: new Date(),
                    legacy: false,
                }],
                { session: dbSession }
            )

            let finalProduct
            let items = []

            if (product.isScript) {
                finalProduct = await Product.findOneAndUpdate(
                    {
                        _id: product._id,
                        active: true,
                    },
                    {
                        $inc: {
                            totalSold: quantity,
                        },
                    },
                    {
                        new: true,
                        session: dbSession,
                    }
                )

                if (!finalProduct) {
                    throw new Error(
                        'Product changed during purchase'
                    )
                }
            } else {
                const popped = await Product.findOneAndUpdate(
                    {
                        _id: product._id,
                        active: true,
                        $expr: {
                            $gte: [
                                { $size: '$stock' },
                                quantity,
                            ],
                        },
                    },
                    [
                        {
                            $set: {
                                lastSold: {
                                    $slice: ['$stock', quantity],
                                },
                                stock: {
                                    $cond: [
                                        {
                                            $gt: [
                                                {
                                                    $subtract: [
                                                        { $size: '$stock' },
                                                        quantity,
                                                    ],
                                                },
                                                0,
                                            ],
                                        },
                                        {
                                            $slice: [
                                                '$stock',
                                                quantity,
                                                {
                                                    $subtract: [
                                                        { $size: '$stock' },
                                                        quantity,
                                                    ],
                                                },
                                            ],
                                        },
                                        [],
                                    ],
                                },
                                totalSold: {
                                    $add: [
                                        '$totalSold',
                                        quantity,
                                    ],
                                },
                            },
                        },
                    ],
                    {
                        new: true,
                        session: dbSession,
                    }
                )

                if (!popped) {
                    const freshProduct = await Product.findById(
                        product._id
                    )
                        .select('stock')
                        .session(dbSession)

                    outcome = {
                        error: 'not_enough_stock',
                        available: freshProduct
                            ? freshProduct.stock.length
                            : 0,
                    }

                    throw Object.assign(
                        new Error('INSUFFICIENT_STOCK'),
                        { purchaseResult: outcome }
                    )
                }

                items = Array.isArray(popped.lastSold)
                    ? popped.lastSold
                    : []

                finalProduct = popped

                await Product.updateOne(
                    { _id: product._id },
                    {
                        $unset: {
                            lastSold: '',
                        },
                    },
                    { session: dbSession }
                )
            }

            await Purchase.create(
                [{
                    transactionId,
                    discordId,
                    growId: user.growId,
                    productId: product.productId,
                    productName: product.name,
                    quantity,
                    totalPrice,
                    totalPriceIDR,
                    isScript: product.isScript,
                    stockItems: items,
                    buyerRoleIds: product.buyerRoleIds || [],
                    scriptChannelId: product.scriptChannelId || null,
                    paymentStatus: 'paid',
                    fulfillmentStatus: 'pending',
                }],
                { session: dbSession }
            )

            outcome = {
                user: paid,
                product: finalProduct,
                items,
                item: items[0],
                transactionId,
                unitPriceWL,
                totalPrice,
                totalPriceIDR,
            }
        })

        return outcome

    } catch (error) {
        if (error.purchaseResult) {
            return error.purchaseResult
        }

        if (
            error.code === 11000 &&
            (
                error.keyPattern?.transactionId ||
                error.keyValue?.transactionId ||
                String(error.message).includes(
                    'uniq_purchase_transaction_id'
                )
            )
        ) {
            return { error: 'duplicate' }
        }

        throw error

    } finally {
        await dbSession.endSession()
    }
}

module.exports = {
    getOrCreateUser,
    addBalance,
    removeBalance,
    setGrowId,
    purchaseProduct,
    escapeRegExp,
    sanitizeQuantity,
}
