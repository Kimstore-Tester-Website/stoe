
const Product = require('../models/product')
const PanelState = require('../models/panel_state')
const { buildProductListPanel, refreshPanelTimestamp } = require('./embeds')

const panelTimers = new Map()
const STOP_CODES = [10008, 10003, 50001]

function shouldStop(err) {
    if (err && STOP_CODES.includes(err.code)) return true
    return Boolean(err && /Unknown Message|Unknown Channel|Missing Access/i.test(err.message || ''))
}

function startPanelRefresh(messages, query, intervalSeconds) {
    const key = messages.map(m => m.id).join('-')
    if (panelTimers.has(key)) clearInterval(panelTimers.get(key))

    const timer = setInterval(async () => {
        try {
            refreshPanelTimestamp()
            const updatedProducts = await Product.find(query)
            await messages[0].edit(buildProductListPanel(updatedProducts))
        } catch (err) {
            if (shouldStop(err)) {
                clearInterval(timer)
                panelTimers.delete(key)
            }
        }
    }, intervalSeconds * 1000)

    panelTimers.set(key, timer)
}

async function restoreStorePanel(client, guildId, intervalSeconds) {
    const state = await PanelState.findOne({ guildId, kind: 'store' })

    if (!state || !state.channelId || !state.messageId || !state.query) return false

    try {
        const channel = await client.channels.fetch(state.channelId)
        if (!channel || channel.guildId !== guildId) return false

        const message = await channel.messages.fetch(state.messageId)
        const products = await Product.find(state.query)

        refreshPanelTimestamp()
        await message.edit(buildProductListPanel(products))

        startPanelRefresh([message], state.query, intervalSeconds)
        return true
    } catch (err) {
        return false
    }
}

module.exports = { startPanelRefresh, restoreStorePanel }
