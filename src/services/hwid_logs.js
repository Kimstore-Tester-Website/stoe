const config = require('../config')
const { formatIDR } = require('./currency')

function maskHwid(value) {
    const normalized = String(value || '')

    if (normalized.length <= 8) {
        return '*'.repeat(normalized.length)
    }

    return `${normalized.slice(0, 4)}...${normalized.slice(-4)}`
}

function maskDiscordId(value) {
    const id = String(value || '')

    if (!id) return '-'

    if (id.length <= 8) {
        return '*'.repeat(id.length)
    }

    return `${id.slice(0, 4)}...${id.slice(-4)}`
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
            '**HWID ACTIVITY**',
            `Action: **${String(details.action || 'UNKNOWN').toUpperCase()}**`,
            `Actor: **${details.actorType || 'System'}** (${maskDiscordId(details.actorId)})`,
            `Buyer: ${maskDiscordId(details.discordId)}`,
            `Product: **${String(details.productId || '-').slice(0, 100)}**`,
            `HWID: \`${maskHwid(details.hwid)}\``,
            `Payment: **${details.paymentMethod || '-'}**`,
            `Tax: **${Number.isFinite(details.taxRate) ? `${Math.round(details.taxRate * 100)}%` : '-'}**`,
            `Change price: **${Number.isSafeInteger(details.changePriceIDR) ? formatIDR(details.changePriceIDR) : '-'}**`,
            `Status: **${String(details.status || '-').slice(0, 100)}**`,
            `Time: <t:${Math.floor(Date.now() / 1000)}:F>`,
        ]

        if (details.reason) {
            lines.push(`Reason: ${String(details.reason).slice(0, 300)}`)
        }

        await channel.send({
            content: lines.join('\n'),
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
    maskHwid,
}
