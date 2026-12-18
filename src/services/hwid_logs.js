const config = require('../config')
const { formatIDR } = require('./currency')

function maskDiscordId(value) {
    const id = String(value || '')

    if (!id) return '-'

    return `${id.slice(0, 2)}***`
}

function formatAction(value) {
    const action = String(value || '').trim().toUpperCase()

    if (action.includes('ADD')) return 'Add HWID'
    if (action.includes('CHANGE')) return 'Change HWID'
    if (action.includes('REMOVE')) return 'Remove HWID'
    if (action.includes('EXPIRED')) return 'Payment Expired'
    if (action.includes('FAILED')) return 'Payment Failed'
    if (action.includes('PAUSED')) return 'Request Paused'

    return action || 'Unknown'
}

function formatChangePrice(details) {
    const action = String(details.action || '').toUpperCase()
    const price = details.changePriceIDR

    if (action.includes('ADD') || price === 0) return 'Free'
    if (Number.isSafeInteger(price) && price > 0) return formatIDR(price)

    return '-'
}

async function logHwidActivity(client, details = {}) {
    const channelId = config.logChannelIds?.hwid

    if (!channelId) {
        console.warn('[HWID LOG] HWID_LOG_CHANNEL_ID is not configured')
        return false
    }

    try {
        const channel = await client?.channels?.fetch(channelId)

        if (!channel || typeof channel.send !== 'function') {
            throw new Error('HWID log channel is unavailable')
        }

        const lines = [
            ':crown: **HWID ACTIVITY** :crown:',
            '',
            `:vaarrow: Action: **${formatAction(details.action)}**`,
            `:vaarrow: Buyer: **${maskDiscordId(details.discordId)}**`,
            `:vaarrow: Product: **${String(details.productId || '-').slice(0, 100)}**`,
            `:vaarrow: Change price: **${formatChangePrice(details)}**`,
        ]

        await channel.send({
            content: lines.join('\\n'),
            allowedMentions: { parse: [] },
        })

        return true
    } catch (error) {
        console.warn('[HWID LOG] Failed to write activity log:', error.message)
        return false
    }
}

module.exports = {
    logHwidActivity,
}
