
const config = require('../config')

async function sendLog(guild, channelId, content, pingEveryone = false) {
    if (!guild || !channelId) return

    try {
        const channel = await guild.client.channels.fetch(channelId)
        if (!channel || typeof channel.send !== 'function') return

        await channel.send({
            content: pingEveryone ? `@everyone\n${content}` : content,
            allowedMentions: { parse: pingEveryone ? ['everyone'] : [] },
        })
    } catch (err) {
        console.warn(`[LOG] Failed on channel ${channelId}: ${err.message}`)
    }
}

async function logPurchase(guild, content) {
    await sendLog(guild, config.logChannelIds.purchase, content)
}

async function logDeposit(guild, content) {
    await sendLog(guild, config.logChannelIds.deposit, content)
}

async function logRestock(guild, content) {
    await sendLog(guild, config.logChannelIds.restock, content, true)
}

async function sendBackupDM(client, content, files = []) {
    if (!config.backupUserIds || config.backupUserIds.length === 0) return

    for (const userId of config.backupUserIds) {
        try {
            const user = await client.users.fetch(userId)
            await user.send({ content, files })
        } catch (e) {
            console.error(`[LOG] Backup DM failed for ${userId}:`, e.message)
        }
    }
}

module.exports = {
    logPurchase,
    logDeposit,
    logRestock,
    sendBackupDM,
}
