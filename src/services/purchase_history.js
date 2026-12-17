const config = require('../config')
const Purchase = require('../models/purchase')
const User = require('../models/user')
const { formatIDR } = require('./currency')

function maskBuyerName(value) {
    const name = String(value || 'Buyer').split('#')[0].trim() || 'Buyer'
    return `${name.slice(0, 2)}***`
}

async function publishPurchaseHistory(client, purchase) {
    if (
        !client ||
        !purchase ||
        purchase.fulfillmentStatus !== 'delivered' ||
        !['lock', 'qris'].includes(purchase.paymentMethod)
    ) {
        return { skipped: true, reason: 'purchase_not_delivered' }
    }

    const channelId = config.logChannelIds?.purchase
    if (!channelId) {
        throw new Error('Purchase log channel is not configured')
    }

    // Resolve the destination before claiming the log. A fetch failure is
    // known to be unsent and can safely be retried by the caller.
    const channel = await client.channels.fetch(channelId)
    if (!channel || typeof channel.send !== 'function') {
        throw new Error('Purchase log channel is unavailable')
    }

    const buyer = await User.findOne({ discordId: purchase.discordId })
        .select('discordTag')

    const claimed = await Purchase.findOneAndUpdate(
        {
            _id: purchase._id,
            fulfillmentStatus: 'delivered',
            $or: [
                { purchaseLogState: 'pending' },
                { purchaseLogState: null },
                { purchaseLogState: { $exists: false } },
            ],
        },
        {
            $set: {
                purchaseLogState: 'sending',
            },
        },
        { new: true }
    )

    if (!claimed) {
        const latest = await Purchase.findById(purchase._id)
            .select('purchaseLogState')
        return {
            skipped: true,
            reason: latest?.purchaseLogState || 'already_claimed',
        }
    }

    const buyerName = maskBuyerName(buyer?.discordTag)
    const lines = [
        `${config.emoji.crown} **Purchase History** ${config.emoji.crown}`,
        '',
        `${config.emoji.arrow} Buyer: **${buyerName}**`,
        `${config.emoji.arrow} Product: **${claimed.productName}**`,
    ]

    if (!claimed.isScript) {
        lines.push(`${config.emoji.arrow} Quantity: **${claimed.quantity}**`)
    }

    lines.push(
        `${config.emoji.arrow} Total: **${formatIDR(claimed.totalPriceIDR)} / ${claimed.totalPrice} ${config.emoji.wl}**`,
        `${config.emoji.arrow} Payment: **${claimed.paymentMethod.toUpperCase()}**`
    )

    let message
    try {
        message = await channel.send({
            content: lines.join('\n'),
            allowedMentions: { parse: [] },
        })
    } catch (error) {
        // Discord may have accepted a request even if the client timed out.
        // Never automatically resend an outcome with an unknown result.
        await Purchase.updateOne(
            { _id: claimed._id, purchaseLogState: 'sending' },
            {
                $set: {
                    purchaseLogState: 'unknown',
                    purchaseLogLastError: String(error.message || error).slice(0, 800),
                },
            }
        ).catch(saveError => {
            console.error('[PURCHASE HISTORY] Failed to persist unknown send state:', saveError)
        })
        throw error
    }

    await Purchase.updateOne(
        { _id: claimed._id, purchaseLogState: 'sending' },
        {
            $set: {
                purchaseLogState: 'sent',
                purchaseLogSentAt: new Date(),
                purchaseLogMessageId: message.id,
                purchaseLogLastError: null,
            },
        }
    )

    return { sent: true, messageId: message.id }
}

module.exports = {
    publishPurchaseHistory,
}
