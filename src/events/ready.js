const config = require('../config')
const Product = require('../models/product')
const PanelState = require('../models/panel_state')
const { buildControlPanel } = require('../services/owner_ui')
const { restoreStorePanel } = require('../services/panel_refresh')
const { buildBuyerPanelPayload } = require('../services/license_buyer_ui')

const STORE_INTERVAL = 30
function isAllowedChannel(channelId) {
    return config.controlPanelChannelIds.includes(String(channelId))
}

function isDatabaseError(err) {
    return Boolean(err && /Mongo|Mongoose/i.test(String(err.name || '')))
}

async function loadPanelPayload() {
    const products = await Product.find({})
    return buildControlPanel(products)
}

async function postToAllowedChannel(client, guild) {
    if (config.controlPanelChannelIds.length === 0) {
        console.warn(`[PANEL] CONTROL_PANEL_CHANNEL_IDS is empty in .env, the control panel was not posted (guild ${guild.id}). Fill .env and restart the bot.`)
        return
    }

    for (const channelId of config.controlPanelChannelIds) {
        try {
            const channel = await client.channels.fetch(channelId)
            if (!channel || channel.guildId !== guild.id) continue
            const perms = channel.permissionsFor(guild.members.me)
            if (!perms || !perms.has('SendMessages')) continue
            const message = await channel.send(await loadPanelPayload())
            await PanelState.findOneAndUpdate(
                { guildId: guild.id, kind: 'control' },
                { guildId: guild.id, kind: 'control', channelId: channel.id, messageId: message.id, updatedAt: new Date() },
                { upsert: true }
            )
            return
        } catch (err) {
            console.warn(`[PANEL] Channel ${channelId} failed, trying the next one from .env (guild ${guild.id}): ${err.message}`)
        }
    }

    console.warn(`[PANEL] No channel from CONTROL_PANEL_CHANNEL_IDS is usable in this guild, the control panel was not posted (guild ${guild.id})`)
}

async function ensureControlPanel(client, guild) {
    const state = await PanelState.findOne({ guildId: guild.id, kind: 'control' })

    if (state && state.channelId && state.messageId) {
        if (!isAllowedChannel(state.channelId)) {
            await PanelState.deleteOne({ _id: state._id }).catch(() => {})
        } else {
            try {
                const channel = await client.channels.fetch(state.channelId)
                const message = await channel.messages.fetch(state.messageId)
                await message.edit(await loadPanelPayload())
                return
            } catch (err) {
                if (isDatabaseError(err)) {
                    console.warn(`[PANEL] Panel payload failed to build, retry on next restart (guild ${guild.id}): ${err.message}`)
                    return
                }
            }
        }
    }

    await postToAllowedChannel(client, guild)
}


async function ensureBuyerLicensePanel(client, guild) {
    const channelId = config.licenseIdentityBuyerPanelChannelId

    if (!channelId) {
        return
    }

    try {
        const channel = await client.channels.fetch(channelId)

        if (!channel || channel.guildId !== guild.id) {
            return
        }

        const permissions = channel.permissionsFor(guild.members.me)

        if (!permissions || !permissions.has('SendMessages')) {
            console.warn(`[LICENSE PANEL] Missing SendMessages permission in channel ${channelId}`)
            return
        }

        const state = await PanelState.findOne({
            guildId: guild.id,
            kind: 'licenseIdentity_buyer',
        })

        if (state?.channelId === channel.id && state.messageId) {
            try {
                const message = await channel.messages.fetch(state.messageId)
                await message.edit(await buildBuyerPanelPayload())
                return
            } catch {
                // Recreate a missing panel message below.
            }
        }

        const message = await channel.send(await buildBuyerPanelPayload())

        await PanelState.findOneAndUpdate(
            { guildId: guild.id, kind: 'licenseIdentity_buyer' },
            {
                guildId: guild.id,
                kind: 'licenseIdentity_buyer',
                channelId: channel.id,
                messageId: message.id,
                updatedAt: new Date(),
            },
            { upsert: true }
        )

        console.log(`[LICENSE PANEL] Buyer panel ready in channel ${channel.id}`)
    } catch (error) {
        console.error(`[LICENSE PANEL] Could not prepare buyer panel in guild ${guild.id}:`, error.message)
    }
}

module.exports = {
    name: 'clientReady',
    once: true,
    async execute(client) {
        client.user.setActivity('Kim Store Assistant', { type: 3 })

        for (const guild of client.guilds.cache.values()) {
            try {
                await ensureControlPanel(client, guild)
            } catch (err) {
                console.error(`[PANEL] Bootstrap failed for guild ${guild.id}:`, err.message)
            }

            try {
                await ensureBuyerLicensePanel(client, guild)
            } catch (err) {
                console.error(`[LICENSE PANEL] Bootstrap failed for guild ${guild.id}:`, err.message)
            }

            try {
                const restored = await restoreStorePanel(client, guild.id, STORE_INTERVAL)
                if (restored > 0) {
                    console.log(`[PANEL] Restored ${restored} store panel(s) for guild ${guild.id}`)
                }
            } catch (err) {
                console.error(`[PANEL] Store panel recovery failed for guild ${guild.id}:`, err.message)
            }
        }
    }
}
