const {
    ActionRowBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    MessageFlags
} = require('discord.js')

const config = require('../config')
const Product = require('../models/product')
const qris = require('../services/qris')
const { getOrCreateUser } = require('../services/store')
const {
    buildBalance,
    buildWorldInfo
} = require('../services/embeds')

const {
    openSetGrowIdModal,
    openBuyConfirm,
    throttle
} = require('./buttons')
const { routePaymentMethodSelect } = require('../services/purchase_flow')
const { resetSelectMessage } = require('../services/interaction')

function openBuyModal(interaction, productId) {
    const transactionId = interaction.id

    const modal = new ModalBuilder()
        .setCustomId(
            `modal_buy_${transactionId}_${productId}`
        )
        .setTitle('Buying Item')

    const amountInput = new TextInputBuilder()
        .setCustomId('buy_amount')
        .setLabel('Amount')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('1')
        .setValue('1')
        .setRequired(false)

    modal.addComponents(
        new ActionRowBuilder().addComponents(amountInput)
    )

    return interaction.showModal(modal)
}

async function handleBuySelect(interaction) {
    const productId = String(interaction.values[0])
        .toLowerCase()
        .trim()

    const product = await Product.findOne({
        productId,
        active: true
    })

    if (!product) {
        return interaction.reply({
            content: `${config.emoji.error} That product is no longer available. Pick another one from the panel.`,
            flags: MessageFlags.Ephemeral
        })
    }

    if (product.isScript) {
        return openBuyConfirm(interaction, product)
    }

    return openBuyModal(
        interaction,
        product.productId
    )
}

function handleTopUpChoice(interaction, user) {
    const choice = interaction.values[0]

    if (choice === 'setgrowid') {
        return openSetGrowIdModal(interaction, user)
    }

    if (choice === 'balance') {
        return interaction.reply({
            content: buildBalance(user),
            flags: MessageFlags.Ephemeral
        })
    }

    if (choice === 'checkworld') {
        return interaction.reply({
            content: buildWorldInfo(),
            flags: MessageFlags.Ephemeral
        })
    }

    if (choice === 'qris') {
        return openQrisModal(interaction, user)
    }
}

function openQrisModal(interaction, user) {
    if (!qris.isConfigured()) {
        return interaction.reply({
            content: `${config.emoji.warning} QRIS payment is not available right now. Use the world deposit instead.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    if (!user.growId) {
        return interaction.reply({
            content: `${config.emoji.warning} Set your GrowID first (Register Account), then pay with QRIS.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    const modal = new ModalBuilder()
        .setCustomId('modal_qris')
        .setTitle('QRIS Top Up')

    const amountInput = new TextInputBuilder()
        .setCustomId('qris_amount')
        .setLabel(`Amount in IDR (min ${qris.minAmount()})`)
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('Example: 50000')
        .setRequired(true)

    modal.addComponents(
        new ActionRowBuilder().addComponents(amountInput)
    )

    return interaction.showModal(modal)
}

const SELECTS = {
    select_buy: handleBuySelect,
    select_topup: handleTopUpChoice,
}

async function handleSelect(interaction) {
    try {
        if (interaction.customId.startsWith('buy_method_')) {
            return await routePaymentMethodSelect(interaction)
        }

        if (throttle(interaction, interaction.customId)) {
            return
        }

        const user = await getOrCreateUser(
            interaction.user.id,
            interaction.user.tag
        )

        const handler = SELECTS[interaction.customId]

        if (!handler) return

        return await handler(interaction, user)
    } finally {
        await resetSelectMessage(interaction)
    }
}

module.exports = handleSelect