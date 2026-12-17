
const mongoose = require('mongoose')

const Purchase = require('../models/purchase')
const Product = require('../models/product')
const User = require('../models/user')
const BalanceTransaction = require('../models/balance_transaction')

async function allocateQrisPurchase(purchaseId) {
    const session = await mongoose.startSession()
    let outcome

    try {
        await session.withTransaction(async () => {
            outcome = undefined

            const purchase = await Purchase.findOne({
                _id: purchaseId,
                paymentMethod: 'qris',
                paymentStatus: 'paid',
                fulfillmentStatus: 'pending',
            }).session(session)

            if (!purchase) {
                const current = await Purchase.findById(
                    purchaseId
                ).session(session)

                if (!current) {
                    outcome = { error: 'purchase_not_found' }
                } else {
                    outcome = {
                        alreadyProcessed: true,
                        status: current.fulfillmentStatus,
                    }
                }

                return
            }

            if (
                !Number.isSafeInteger(purchase.quantity) ||
                purchase.quantity <= 0
            ) {
                throw new Error('Invalid purchase quantity')
            }

            const product = await Product.findOne({
                productId: purchase.productId,
            }).session(session)

            if (!product) {
                throw new Error(
                    'Paid purchase product no longer exists'
                )
            }

            if (purchase.isScript) {
                const updatedProduct = await Product.updateOne(
                    { _id: product._id },
                    {
                        $inc: {
                            totalSold: purchase.quantity,
                        },
                    },
                    { session }
                )

                if (updatedProduct.modifiedCount !== 1) {
                    throw new Error(
                        'Failed to update script sales count'
                    )
                }

                const started = await Purchase.updateOne(
                    {
                        _id: purchase._id,
                        paymentStatus: 'paid',
                        fulfillmentStatus: 'pending',
                    },
                    {
                        $set: {
                            fulfillmentStatus: 'delivering',
                            deliveryStartedAt: new Date(),
                            lastDeliveryError: null,
                        },
                    },
                    { session }
                )               

                if (started.modifiedCount !== 1) {
                    throw new Error(
                        'Failed to start script fulfillment'
                    )
                }

                outcome = {
                    allocated: true,
                    isScript: true,
                    purchaseId: purchase._id,
                }

                return
            }

            const popped = await Product.findOneAndUpdate(
                {
                    _id: product._id,
                    $expr: {
                        $gte: [
                            { $size: '$stock' },
                            purchase.quantity,
                        ],
                    },
                },
                [
                    {
                        $set: {
                            lastSold: {
                                $slice: [
                                    '$stock',
                                    purchase.quantity,
                                ],
                            },
                            stock: {
                                $cond: [
                                    {
                                        $gt: [
                                            {
                                                $subtract: [
                                                    { $size: '$stock' },
                                                    purchase.quantity,
                                                ],
                                            },
                                            0,
                                        ],
                                    },
                                    {
                                        $slice: [
                                            '$stock',
                                            purchase.quantity,
                                            {
                                                $subtract: [
                                                    { $size: '$stock' },
                                                    purchase.quantity,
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
                                    purchase.quantity,
                                ],
                            },
                        },
                    },
                ],
                {
                    new: true,
                    session,
                }
            )

            if (!popped) {
                if (
                    !Number.isSafeInteger(purchase.totalPrice) ||
                    purchase.totalPrice <= 0
                ) {
                    throw new Error(
                        'Invalid WL compensation amount'
                    )
                }

                const compensationTxId =
                    `${purchase.transactionId}:qris-stockout`

                const existingLedger = await BalanceTransaction.findOne({
                    transactionId: compensationTxId,
                }).session(session)

                if (existingLedger) {
                    throw new Error(
                        'Compensation ledger exists while purchase is pending'
                    )
                }

                const user = await User.findOneAndUpdate(
                    {
                        discordId: purchase.discordId,
                        balance: {
                            $lte:
                                Number.MAX_SAFE_INTEGER -
                                purchase.totalPrice,
                        },
                        'transactions.transactionId': {
                            $ne: compensationTxId,
                        },
                    },
                    {
                        $inc: {
                            balance: purchase.totalPrice,
                        },
                        $push: {
                            transactions: {
                                type: 'qris_stockout_compensation',
                                amount: purchase.totalPrice,
                                description:
                                    `Stock-out compensation for ${purchase.productName}`,
                                transactionId: compensationTxId,
                                productId: purchase.productId,
                                date: new Date(),
                            },
                        },
                    },
                    {
                        new: true,
                        session,
                    }
                )

                if (!user) {
                    throw new Error(
                        'Unable to credit WL compensation'
                    )
                }

                await BalanceTransaction.create(
                    [{
                        transactionId: compensationTxId,
                        discordId: purchase.discordId,
                        type: 'qris_stockout_compensation',
                        amount: purchase.totalPrice,
                        description:
                            `Stock-out compensation for ${purchase.productName}`,
                        productId: purchase.productId,
                        date: new Date(),
                        legacy: false,
                    }],
                    { session }
                )

                const compensated = await Purchase.updateOne(
                    {
                        _id: purchase._id,
                        paymentStatus: 'paid',
                        fulfillmentStatus: 'pending',
                    },
                    {
                        $set: {
                            fulfillmentStatus: 'compensated',
                            compensationWL: purchase.totalPrice,
                            compensationTransactionId:
                                compensationTxId,
                            compensatedAt: new Date(),
                            lastDeliveryError: null,
                        },
                    },
                    { session }
                )

                if (compensated.modifiedCount !== 1) {
                    throw new Error(
                        'Failed to record WL compensation'
                    )
                }

                outcome = {
                    compensated: true,
                    amountWL: purchase.totalPrice,
                    purchaseId: purchase._id,
                }

                return
            }

            const items = Array.isArray(popped.lastSold)
                ? popped.lastSold
                : []

            if (
                items.length !== purchase.quantity ||
                items.some(item =>
                    typeof item !== 'string' || !item.length
                )
            ) {
                throw new Error(
                    'Allocated stock count or content is invalid'
                )
            }

            const updated = await Purchase.updateOne(
                {
                    _id: purchase._id,
                    paymentStatus: 'paid',
                    fulfillmentStatus: 'pending',
                },
                {
                    $set: {
                        stockItems: items,
                        fulfillmentStatus: 'delivering',
                        deliveryStartedAt: new Date(),
                        lastDeliveryError: null,
                    },
                },
                { session }
            )

            if (updated.modifiedCount !== 1) {
                throw new Error(
                    'Failed to save allocated stock'
                )
            }

            outcome = {
                allocated: true,
                isScript: false,
                itemCount: items.length,
                purchaseId: purchase._id,
            }

            await Product.updateOne(
                { _id: product._id },
                { $unset: { lastSold: '' } },
                { session }
            )
        })

        return outcome

    } finally {
        await session.endSession()
    }
}

module.exports = {
    allocateQrisPurchase,
}
