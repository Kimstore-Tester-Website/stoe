
const {
    ActionRowBuilder,
    StringSelectMenuBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    MessageFlags,
} = require('discord.js')

const config = require('../config')
const Product = require('../models/product')
const settings = require('./settings')
const { formatCurrency, formatIDR, idrToWL } = require('./currency')

const pendingSelections = new Map()
const activeConfirmations = new Map()

function paymentMethodRow(transactionId) {
    return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
            .setCustomId(`buy_method_${transactionId}`)
            .setPlaceholder('Choose payment method')
            .setMinValues(1)
            .setMaxValues(1)
            .addOptions(
                {
                    label: 'Lock Balance',
                    description: 'Pay using your existing WL balance',
                    value: 'lock',
                    emoji: config.emoji.wl,
                },
                {
                    label: 'QRIS',
                    description: 'Pay directly using QRIS',
                    value: 'qris',
                    emoji: config.emoji.qris,
                },
            )
    )
}

function confirmationRow(transactionId) {
    return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`buy_confirm_${transactionId}`)
            .setLabel('Confirm Purchase')
            .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
            .setCustomId(`buy_cancel_${transactionId}`)
            .setLabel('Cancel')
            .setStyle(ButtonStyle.Danger),
    )
}

async function openPaymentMethodSelect(interaction, product, quantity, transactionId) {
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
        return interaction.reply({
            content: `${config.emoji.error} Invalid purchase quantity. Please select the product again.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    pendingSelections.set(interaction.user.id, {
        transactionId: String(transactionId),
        productId: product.productId.toLowerCase(),
        quantity,
        messageId: null,
    })

    await interaction.reply({
        content: [
            `${config.emoji.verify} Choose how you want to pay`,
        ].join('\n'),
        components: [paymentMethodRow(transactionId)],
        flags: MessageFlags.Ephemeral,
    })

    const message = await interaction.fetchReply()
    const current = pendingSelections.get(interaction.user.id)

    if (current?.transactionId === String(transactionId)) {
        current.messageId = message.id
    }
}

async function routePaymentMethodSelect(interaction) {
    const match = interaction.customId.match(/^buy_method_(\d+)$/)

    if (!match) return

    const transactionId = match[1]
    const userId = interaction.user.id
    const selection = pendingSelections.get(userId)

    if (
        !selection ||
        selection.transactionId !== transactionId ||
        selection.messageId !== interaction.message.id
    ) {
        return interaction.update({
            content: `${config.emoji.warning} This purchase session has expired. Please select the product again.`,
            embeds: [],
            components: [],
        })
    }

    const paymentMethod = interaction.values[0]

    if (!['lock', 'qris'].includes(paymentMethod)) {
        return interaction.update({
            content: `${config.emoji.error} Invalid payment method. Please select the product again.`,
            embeds: [],
            components: [],
        })
    }

    const product = await Product.findOne({
        productId: selection.productId,
        active: true,
    })

    if (!product) {
        pendingSelections.delete(userId)
        return interaction.update({
            content: `${config.emoji.error} This product is no longer available.`,
            embeds: [],
            components: [],
        })
    }

    const rate = settings.getSync('gtid_buy_rate_dl', 0)
    const unitPriceWL = idrToWL(product.priceIDR, rate)
    const totalPriceIDR = product.priceIDR * selection.quantity
    const totalPriceWL = Number.isSafeInteger(unitPriceWL)
        ? unitPriceWL * selection.quantity
        : null

    const priceLine = Number.isSafeInteger(totalPriceIDR) && totalPriceIDR > 0
        ? `${formatIDR(totalPriceIDR)}${Number.isSafeInteger(totalPriceWL) && totalPriceWL > 0 ? ` / ${formatCurrency(totalPriceWL)}` : ''}`
        : 'Price unavailable'

    const methodLabel = paymentMethod === 'lock'
        ? 'Lock Balance'
        : 'QRIS'

    const embed = new EmbedBuilder()
        .setColor(config.colors.primary)
        .setDescription([
            `${config.emoji.arrow} Product: **${product.name}**`,
            `${config.emoji.arrow} Code: **${product.productId}**`,
            ...(!product.isScript
                ? [`${config.emoji.arrow} Quantity: **${selection.quantity}**`]
                : []),
            `${config.emoji.arrow} Total: **${priceLine}**`,
            `${config.emoji.arrow} Payment Method: **${methodLabel}**`,
            '',
            `${config.emoji.warning} Once you confirm, payment processing starts and this purchase cannot be canceled.`,
        ].join('\n'))

    activeConfirmations.set(userId, {
        transactionId,
        productId: selection.productId,
        quantity: selection.quantity,
        paymentMethod,
        messageId: interaction.message.id,
    })

    pendingSelections.delete(userId)

    return interaction.update({
        content: null,
        embeds: [embed],
        components: [confirmationRow(transactionId)],
    })
}

function getActiveConfirmation(userId) {
    return activeConfirmations.get(userId) || null
}

function clearActiveConfirmation(userId) {
    activeConfirmations.delete(userId)
}

module.exports = {
    openPaymentMethodSelect,
    routePaymentMethodSelect,
    getActiveConfirmation,
    clearActiveConfirmation,
}
