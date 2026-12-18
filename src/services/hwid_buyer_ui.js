const {
    EmbedBuilder,
    ActionRowBuilder,
    StringSelectMenuBuilder,
    ButtonBuilder,
    ButtonStyle,
} = require('discord.js')

const config = require('../config')
const Product = require('../models/product')
const User = require('../models/user')
const ScriptAccess = require('../models/script_access')
const PanelState = require('../models/panel_state')
const settings = require('./settings')
const { formatIDR, formatCurrency, idrToWL } = require('./currency')
const { calculateChangePrice } = require('./hwid')

async function buildBuyerPanelPayload() {
    const [products, totalUsers, totalActiveHwid] = await Promise.all([
        Product.find({
            isScript: true,
        }).sort({ name: 1 }).limit(25).lean(),
        User.countDocuments({}),
        ScriptAccess.countDocuments({
            hwidNormalized: { $type: 'string' },
        }),
    ])

    const embed = new EmbedBuilder()
        .setColor(config.colors.info)
        .setDescription([
            `${config.emoji.verify} **Buyer HWID Control Panel**`,
            '',
            `${config.emoji.arrow} Total Users: **${totalUsers.toLocaleString('en-US')}**`,
            `${config.emoji.arrow} Total HWID Active: **${totalActiveHwid.toLocaleString('en-US')}**`,
            '',
            `${config.emoji.faq} Select a Script Product to manage your HWID.`,
        ].join('\n'))

    const menu = new StringSelectMenuBuilder()
        .setCustomId('hwid_buyer_product')
        .setPlaceholder('Select your Script Product')
        .setMinValues(1)
        .setMaxValues(1)

    if (products.length > 0) {
        menu.addOptions(products.map(product => ({
        label: String(product.name).slice(0, 100),
        value: product.productId,
        emoji: config.emoji.success,
        description: `Product ID: ${product.productId}`.slice(0, 100),
        })))
    } else {
        menu.addOptions({
            label: 'No Script Products available',
            value: 'hwid_none',
            emoji: config.emoji.error,
            description: 'There are no active Script Products',
        })
        menu.setDisabled(true)
    }

    return {
        embeds: [embed],
        components: [
            new ActionRowBuilder().addComponents(menu),
        ],
    }
}


async function refreshBuyerHwidPanel(client, guildId) {
    if (!client || !guildId) return false

    try {
        const state = await PanelState.findOne({
            guildId: String(guildId),
            kind: 'hwid_buyer',
        })

        if (!state?.channelId || !state?.messageId) return false

        const channel = await client.channels.fetch(state.channelId)
        const message = await channel.messages.fetch(state.messageId)

        await message.edit(await buildBuyerPanelPayload())
        return true
    } catch (error) {
        console.warn('[HWID PANEL] Could not refresh buyer panel:', error.message)
        return false
    }
}

function buildBuyerManagement(product, access, entitlement, activeRequest = null) {
    const currentHwid = access?.hwidNormalized || null
    const lines = [
        `${config.emoji.verify} **HWID Management**`,
        `${config.emoji.arrow} Script Product: **${product.name}**`,
        `${config.emoji.arrow} Product ID: **${product.productId}**`,
        `${config.emoji.arrow} Current HWID: ${currentHwid ? `\`${currentHwid}\`` : '**Not registered**'}`,
    ]

    if (currentHwid && access?.originalPurchasePriceIDR) {
        const changePriceIDR = calculateChangePrice(access.originalPurchasePriceIDR)
        const buyRateDL = settings.getSync('gtid_buy_rate_dl', 0)
        const changePriceWL = idrToWL(changePriceIDR, buyRateDL)    

        const priceText = Number.isSafeInteger(changePriceWL) && changePriceWL > 0
            ? `${formatIDR(changePriceIDR)} / ${formatCurrency(changePriceWL)}`
            : `${formatIDR(changePriceIDR)} / Rate unavailable` 

        lines.push(
            `${config.emoji.arrow} Change price: **${priceText}**`
        )
    }

    const buttons = []

    if (activeRequest) {
        if (
            activeRequest.paymentMethod === 'qris' &&
            activeRequest.paymentStatus === 'pending' &&
            activeRequest.applicationStatus === 'pending' &&
            activeRequest.fintarExpiresAt &&
            new Date(activeRequest.fintarExpiresAt).getTime() <= Date.now()
        ) {
            lines.push(
                '',
                `${config.emoji.warning} The QRIS session has expired and its final payment status is being checked.`,
                'Do not create another payment until reconciliation finishes.'
            )
        } else if (
            activeRequest.paymentMethod === 'qris' &&
            activeRequest.paymentStatus === 'pending' &&
            activeRequest.applicationStatus === 'pending'
        ) {
            lines.push(
                '',
                `${config.emoji.warning} Your QRIS HWID Change request is still pending.`,
                `${config.emoji.arrow} Order ID: \`${activeRequest.transactionId}\``,
                'Resume the same payment request to retry safely. Do not create or pay a second request.'
            )

            buttons.push(
                new ButtonBuilder()
                    .setCustomId(`hwid_buyer_resume_qris_${product.productId}`)
                    .setLabel('Resume QRIS Request')
                    .setStyle(ButtonStyle.Primary)
            )
        } else if (activeRequest.applicationStatus === 'manual_review') {
            lines.push(
                '',
                `${config.emoji.warning} Your previous HWID Change requires Owner review.`,
                'No new HWID Change can be started until the Store Owner resolves it.'
            )
        } else {
            lines.push(
                '',
                `${config.emoji.warning} An HWID Change request is already being processed.`,
                `${config.emoji.arrow} Order ID: \`${activeRequest.transactionId}\``
            )
        }
    } else if (currentHwid) {
        buttons.push(
            new ButtonBuilder()
                .setCustomId(`hwid_buyer_change_lock_${product.productId}`)
                .setLabel('Change with Balance')
                .setStyle(ButtonStyle.Primary),
            new ButtonBuilder()
                .setCustomId(`hwid_buyer_change_qris_${product.productId}`)
                .setLabel('Change with QRIS')
                .setStyle(ButtonStyle.Secondary)
        )
    } else if (!entitlement?.freeAddUsed) {
        buttons.push(
            new ButtonBuilder()
                .setCustomId(`hwid_buyer_add_${product.productId}`)
                .setLabel('Free Add')
                .setStyle(ButtonStyle.Success)
        )
    } else {
        lines.push(
            '',
            `${config.emoji.warning} Your lifetime Free Add has already been used. Contact the Store Owner if you need help.`
        )
    }

    return {
        content: lines.join('\n'),
        embeds: [],
        components: buttons.length
            ? [new ActionRowBuilder().addComponents(buttons)]
            : [],
    }
}

module.exports = {
    buildBuyerPanelPayload,
    buildBuyerManagement,
    refreshBuyerHwidPanel,
}
