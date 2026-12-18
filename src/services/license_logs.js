
const config = require('../config')
const User = require('../models/user')
const settings = require('./settings')
const { formatProductPrice } = require('./currency')

function maskBuyerName(value) {
    const name = String(value || 'Buyer').split('#')[0].trim() || 'Buyer'
    return name.slice(0, 2) + '***'
}

function formatAction(value) {
    const action = String(value || '').trim().toUpperCase()

    if (action.includes('ADD')) return 'Add License Identity'
    if (action.includes('CHANGE')) return 'Change License Identity'
    if (action.includes('REMOVE')) return 'Remove License Identity'
    if (action.includes('EXPIRED')) return 'Payment Expired'
    if (action.includes('FAILED')) return 'Payment Failed'
    if (action.includes('PAUSED')) return 'Request Paused'

    return action || 'Unknown'
}

function formatChangePrice(details) {
    const action = String(details.action || '').toUpperCase()
    const price = details.changePriceIDR

    if (String(details.status || '').toUpperCase() === 'FAILED') return '-'
    if (action.includes('ADD') || price === 0) return 'Free'
    if (!Number.isSafeInteger(price) || price <= 0) return '-'

    return formatProductPrice(
        price,
        settings.getSync('gtid_buy_rate_dl', 0)
    )
}

async function logLicenseActivity(client, details = {}) {
    const channelId = config.logChannelIds?.license

    if (!channelId) {
        console.warn('[LICENSE LOG] LICENSE_LOG_CHANNEL_ID is not configured')
        return false
    }

    try {
        const [channel, buyer] = await Promise.all([
            client?.channels?.fetch(channelId),
            details.discordId
                ? User.findOne({ discordId: String(details.discordId) })
                    .select('discordTag')
                    .lean()
                : Promise.resolve(null),
        ])

        if (!channel || typeof channel.send !== 'function') {
            throw new Error('LICENSE log channel is unavailable')
        }

        const lines = [
            `${config.emoji.crown} **License Identity Activity** ${config.emoji.crown}`,
            '',
            `${config.emoji.arrow} Action: **${formatAction(details.action)}**`,
            `${config.emoji.arrow} Status: **${String(details.status || 'UNKNOWN').toUpperCase()}**`,
            `${config.emoji.arrow} Buyer: **${maskBuyerName(buyer?.discordTag)}**`,
            `${config.emoji.arrow} Product: **${String(details.productId || '-').slice(0, 100)}**`,
            `${config.emoji.arrow} Change price: **${formatChangePrice(details)}**`,
        ]

        if (String(details.status || '').toUpperCase() === 'FAILED' && details.reason) {
            lines.push(`${config.emoji.arrow} Reason: **${String(details.reason).slice(0, 300)}**`)
        }

        await channel.send({
            content: lines.join('\n'),
            allowedMentions: { parse: [] },
        })

        return true
    } catch (error) {
        console.warn('[LICENSE LOG] Failed to write activity log:', error.message)
        return false
    }
}

module.exports = {
    logLicenseActivity,
}
