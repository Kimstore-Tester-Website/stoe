
const { formatIDR } = require('./currency')
const Purchase = require('../models/purchase')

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
            '**QRIS PAYMENT EXPIRED**',
            '',
            'Your payment session has expired.',
            'No payment was confirmed for this order.',
        ],

        failed: [
            '**QRIS PAYMENT FAILED**',
            '',
            'Your payment could not be completed.',
        ],

        processing: [
            '**PAYMENT RECEIVED**',
            '',
            'Your payment has been verified.',
            'Your order is currently being processed.',
        ],

        success: [
            '**PURCHASE SUCCESSFUL!**',
            '',
            'Your payment has been verified and your order has been delivered.',
        ],

        manual_review: [
            '**PAYMENT RECEIVED**',
            '',
            'Your payment has been verified, but your order requires manual review.',
            'Please wait for further assistance.',
        ],

        compensated: [
            '**PURCHASE UPDATE**',
            '',
            'Your payment was received, but the product was out of stock.',
            `**${purchase.compensationWL || 0} WL** has been credited to your balance.`,
        ],
    }

    const messageLines = statusMessages[status]

    if (!messageLines) {
        return null
    }

    return [
        ...messageLines,
        '',
        `Product: **${purchase.productName}**`,
        `Quantity: **${purchase.quantity}**`,
        `Amount: **${formatIDR(purchase.totalPriceIDR)}**`,
        `Order ID: \`${purchase.transactionId}\``,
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

    const attemptId = require('crypto').randomUUID()
    const staleBefore = new Date(Date.now() - 2 * 60 * 1000)

    let claimed = false

    try {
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
                },
            }
        )

        if (claim.modifiedCount !== 1) {
            return false
        }

        claimed = true

        const latest = await Purchase.findById(purchase._id)

        if (!latest) {
            throw new Error('QRIS purchase no longer exists')
        }

        const status = resolveQrisDmStatus(latest)
        const content = buildQrisDmContent(latest, status)

        if (!content) {
            return false
        }

        const stillOwner = await Purchase.exists({
            _id: purchase._id,
            qrisDmEditAttemptId: attemptId,
        })

        if (!stillOwner) {
            return false
        }

        const channel = await client.channels.fetch(
            latest.qrisDmChannelId
        )

        if (!channel?.isDMBased()) {
            throw new Error('QRIS DM channel is unavailable')
        }

        const message = await channel.messages.fetch(
            latest.qrisDmMessageId
        )

        await message.edit({
            content,
            attachments: [],
        })

        return true
    } catch (error) {
        console.warn(
            '[QRIS DM STATUS] Failed to update:',
            purchase.transactionId,
            error.message
        )

        return false
    } finally {
        if (claimed) {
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
}

module.exports = {
    updateQrisDmStatus,
}
