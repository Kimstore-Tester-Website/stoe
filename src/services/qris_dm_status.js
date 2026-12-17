
const { formatIDR } = require('./currency')

async function updateQrisDmStatus(client, purchase, status) {
    if (
        !client ||
        !purchase?.qrisDmChannelId ||
        !purchase?.qrisDmMessageId
    ) {
        return false
    }

    const statusMessages = {
        expired: [
            '**QRIS PAYMENT EXPIRED**',
            '',
            'Your payment session has expired.',
            'No payment was confirmed for this order.',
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
        return false
    }

    const content = [
        ...messageLines,
        '',
        `Product: **${purchase.productName}**`,
        `Quantity: **${purchase.quantity}**`,
        `Amount: **${formatIDR(purchase.totalPriceIDR)}**`,
        `Order ID: \`${purchase.transactionId}\``,
    ].join('\n')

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
    }
}

module.exports = {
    updateQrisDmStatus,
}
