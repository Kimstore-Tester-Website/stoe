
const { formatIDR } = require('./currency')
const Purchase = require('../models/purchase')
const config = require('../config')

function resolveQrisDmStatus(purchase) {
    if (purchase.fulfillmentStatus === 'delivered') {
        return 'success'
    }

    if (purchase.fulfillmentStatus === 'compensated') {
        return 'compensated'
    }

    if (purchase.fulfillmentStatus === 'manual_review') {
        return 'manual_review'
    }

    if (purchase.paymentStatus === 'paid') {
        return 'processing'
    }

    if (purchase.paymentStatus === 'failed') {
        return 'failed'
    }

    if (purchase.paymentStatus === 'expired') {
        return 'expired'
    }

    return null
}

function buildQrisDmContent(purchase, status) {
    const statusMessages = {
        expired: [
            `${config.emoji.error} **QRIS PAYMENT EXPIRED**`,
            '',
            `${config.emoji.arrow} Your payment session has expired.`,
            `${config.emoji.arrow} No payment was confirmed for this order.`,
        ],

        failed: [
            `${config.emoji.error} **QRIS PAYMENT FAILED**`,
            '',
            `${config.emoji.arrow} Your payment could not be completed.`,
        ],

        processing: [
            `${config.emoji.success} **PAYMENT RECEIVED**`,
            '',
            `${config.emoji.arrow} Your payment has been verified.`,
            `${config.emoji.arrow} Your order is currently being processed.`,
        ],

        success: [
            `${config.emoji.success} **Purchase Successful**`,
            '',
            `${config.emoji.arrow} Your payment has been verified and your order has been delivered.`,
        ],

        manual_review: [
            `${config.emoji.success} **PAYMENT RECEIVED**`,
            '',
            `${config.emoji.arrow} Your payment has been verified, but your order requires manual review.`,
            `${config.emoji.arrow} Please wait for further assistance.`,
        ],

        compensated: [
            `${config.emoji.success} **PURCHASE UPDATE**`,
            '',
            `${config.emoji.arrow} Your payment was received, but the product was out of stock.`,
            `${config.emoji.arrow} **${purchase.compensationWL || 0} WL** has been credited to your balance.`,
        ],
    }

    const messageLines = statusMessages[status]

    if (!messageLines) {
        return null
    }

    return [
        ...messageLines,
        '',
        `${config.emoji.arrow} Product: **${purchase.productName}**`,
        `${config.emoji.arrow} Quantity: **${purchase.quantity}**`,
        `${config.emoji.arrow} Amount: **${formatIDR(purchase.totalPriceIDR)}**`,
        `${config.emoji.arrow} Order ID: \`${purchase.transactionId}\``,
    ].join('\n')
}

async function updateQrisDmStatus(client, purchase, requestedStatus) {
    if (
        !client ||
        !purchase?._id ||
        !purchase?.qrisDmChannelId ||
        !purchase?.qrisDmMessageId ||
        !requestedStatus
    ) {
        return false
    }

    const crypto = require('crypto')
    const attemptId = crypto.randomUUID()
    const staleBefore = new Date(Date.now() - 10 * 60 * 1000)

    const claim = await Purchase.updateOne(
        {
            _id: purchase._id,
            qrisDmChannelId: purchase.qrisDmChannelId,
            qrisDmMessageId: purchase.qrisDmMessageId,
            $or: [
                { qrisDmEditAttemptId: null },
                { qrisDmEditAttemptId: { $exists: false } },
                { qrisDmEditClaimedAt: { $lte: staleBefore } },
            ],
        },
        {
            $set: {
                qrisDmEditAttemptId: attemptId,
                qrisDmEditClaimedAt: new Date(),
                qrisDmEditPending: false,
            },
        }
    )

    if (claim.modifiedCount !== 1) {
        await Purchase.updateOne(
            {
                _id: purchase._id,
                qrisDmEditAttemptId: { $ne: null },
            },
            {
                $set: {
                    qrisDmEditPending: true,
                },
            }
        ).catch(() => {})

        return false
    }

    let updated = false

    try {
        const channel = await client.channels.fetch(
            purchase.qrisDmChannelId
        )

        if (!channel?.isDMBased()) {
            throw new Error('QRIS DM channel is unavailable')
        }

        const message = await channel.messages.fetch(
            purchase.qrisDmMessageId
        )

        for (let attempt = 0; attempt < 5; attempt++) {
            const latest = await Purchase.findById(purchase._id)

            if (!latest) {
                throw new Error('QRIS purchase no longer exists')
            }

            const status = resolveQrisDmStatus(latest)
            const content = buildQrisDmContent(latest, status)

            if (!content) {
                return false
            }

            const ownership = await Purchase.exists({
                _id: purchase._id,
                qrisDmEditAttemptId: attemptId,
            })

            if (!ownership) {
                return false
            }

            await message.edit({
                content,
                attachments: [],
            })

            updated = true

            const afterEdit = await Purchase.findById(purchase._id)

            if (!afterEdit) {
                return true
            }

            const afterStatus = resolveQrisDmStatus(afterEdit)
            const pending = afterEdit.qrisDmEditPending === true

            if (afterStatus === status && !pending) {
                break
            }

            await Purchase.updateOne(
                {
                    _id: purchase._id,
                    qrisDmEditAttemptId: attemptId,
                },
                {
                    $set: {
                        qrisDmEditPending: false,
                    },
                }
            )
        }

        return updated
    } catch (error) {
        console.warn(
            '[QRIS DM STATUS] Failed to update:',
            purchase.transactionId,
            error.message
        )

        return false
    } finally {
        await Purchase.updateOne(
            {
                _id: purchase._id,
                qrisDmEditAttemptId: attemptId,
            },
            {
                $set: {
                    qrisDmEditAttemptId: null,
                    qrisDmEditClaimedAt: null,
                },
            }
        ).catch(error => {
            console.error(
                '[QRIS DM STATUS] Failed to release edit claim:',
                purchase.transactionId,
                error.message
            )
        })
    }
}

module.exports = {
    updateQrisDmStatus,
}
