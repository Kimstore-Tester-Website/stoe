const {
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ActionRowBuilder,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    MessageFlags,
} = require('discord.js')

const config = require('../config')
const settings = require('../services/settings')
const Product = require('../models/product')
const User = require('../models/user')
const { consumeCooldown } = require('../services/cooldown')
const { isOwner } = require('../services/access')
const { formatCurrency, formatIDR, idrToWL } = require('../services/currency')
const { executePurchase } = require('./modals')
const {
    openPaymentMethodSelect,
    getActiveConfirmation,
    clearActiveConfirmation,
} = require('../services/purchase_flow')
const { createQrisPurchase } = require('../services/qris_purchase')

function throttle(interaction, action = interaction.customId) {
    if (isOwner(interaction.member)) return false

    const remaining = consumeCooldown(
        interaction.user.id,
        action
    )

    if (remaining > 0) {
        interaction.deferUpdate().catch(() => {})
        return true
    }

    return false
}

function openSetGrowIdModal(interaction, user, purchaseTransactionId = null) {
    const modal = new ModalBuilder()
        .setCustomId(purchaseTransactionId
            ? `modal_setgrowid_purchase_${purchaseTransactionId}`
            : 'modal_setgrowid')
        .setTitle('Set GrowID')

    const growIdInput = new TextInputBuilder()
        .setCustomId('growid_input')
        .setLabel('Your Growtopia GrowID')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('Example: KimStore')
        .setMinLength(3)
        .setMaxLength(20)
        .setRequired(true)

    if (user.growId) {
        growIdInput.setValue(user.growId)
    }

    modal.addComponents(
        new ActionRowBuilder().addComponents(growIdInput)
    )

    return interaction.showModal(modal)
}

async function openBuyConfirm(interaction, product) {
    return openPaymentMethodSelect(
        interaction,
        product,
        1,
        interaction.id
    )
}

async function routeBuyButton(interaction) {
    const isConfirm = interaction.customId.startsWith('buy_confirm_')
    const isCancel = interaction.customId.startsWith('buy_cancel_')

    if (!isConfirm && !isCancel) return

    const match = interaction.customId.match(
        /^buy_(?:confirm|cancel)_(\d+)$/
    )

    if (!match) {
        return interaction.update({
            content: `${config.emoji.error} Invalid purchase confirmation.`,
            embeds: [],
            components: [],
        })
    }

    const transactionId = match[1]
    const userId = interaction.user.id
    const confirmation = getActiveConfirmation(userId)

    if (
        !confirmation ||
        confirmation.transactionId !== transactionId ||
        confirmation.messageId !== interaction.message.id
    ) {
        return interaction.update({
            content: `${config.emoji.warning} This confirmation has expired. Please select the product again.`,
            embeds: [],
            components: [],
        })
    }

    const action = isConfirm ? 'buy_confirm' : 'buy_cancel'

    if (throttle(interaction, action)) return

    if (isCancel) {
        clearActiveConfirmation(userId)

        return interaction.update({
            content: `${config.emoji.error} Purchase canceled. Pick a product again when you are ready.`,
            embeds: [],
            components: [],
        })
    }

    if (confirmation.paymentMethod === 'qris') {
        try {
            const user = await User.findOne({
                discordId: userId,
            }).select('growId')

            if (!user?.growId) {
                return openSetGrowIdModal(
                    interaction,
                    user || {},
                    transactionId
                )
            }
        } catch (error) {
            console.error('[QRIS] Failed to verify buyer GrowID:', error)

            return interaction.reply({
                content: `${config.emoji.error} We could not verify your GrowID right now. No payment was created. Please try again later.`,
                flags: MessageFlags.Ephemeral,
            })
        }
    }

    await interaction.deferUpdate()

    await interaction.editReply({
        content: `${config.emoji.loading} Processing your purchase...`,
        embeds: [],
        components: [],
    })

    try {
        const product = await Product.findOne({
            productId: confirmation.productId,
            active: true,
        })

        if (!product) {
            clearActiveConfirmation(userId)

            return interaction.editReply({
                content: `${config.emoji.error} That product is no longer available. Pick another one from the panel.`,
                embeds: [],
                components: [],
            })
        }

        if (confirmation.paymentMethod === 'qris') {
            const totalPriceIDR = product.priceIDR * confirmation.quantity

            if (!Number.isSafeInteger(totalPriceIDR) || totalPriceIDR < 1000) {
                clearActiveConfirmation(userId)         

                return interaction.editReply({
                    content: [
                        `${config.emoji.error} **QRIS Minimum Payment**`,
                        `${config.emoji.arrow} QRIS payments require a minimum purchase of **Rp1.000**.`,
                        `${config.emoji.arrow} Your purchase total: **${formatIDR(totalPriceIDR)}**.`,
                        `${config.emoji.arrow} Please increase the quantity or choose Pay via LOCK.`,
                    ].join('\n'),
                    embeds: [],
                    components: [],
                    files: [],
                })
            }

            if (!product.isScript) {
                const availableStock = Array.isArray(product.stock)
                    ? product.stock.length
                    : 0         

                if (availableStock < confirmation.quantity) {
                    clearActiveConfirmation(userId)         

                    return interaction.editReply({
                        content: [
                            `${config.emoji.error} **Not Enough Stock.**`,
                            `${config.emoji.arrow} Requested: **${confirmation.quantity}** item(s).`,
                            `${config.emoji.arrow} Available: **${availableStock}** item(s).`,
                            `${config.emoji.arrow} Please select another quantity or try again later.`,
                        ].join('\n'),
                        embeds: [],
                        components: [],
                        files: [],
                    })
                }
            }
            const result = await createQrisPurchase(
                interaction,
                product,
                confirmation.quantity,
                transactionId
            )

            const errors = {
                invalid_transaction: 'Invalid purchase session. Please select the product again.',
                invalid_quantity: 'Invalid purchase quantity.',
                invalid_price: 'This product has an invalid price. Please contact the store owner.',
                no_growid: 'Set your GrowID first, then try purchasing again.',
                active_payment_exists: 'You already have an active QRIS payment. Please complete that payment before creating another one.',
                duplicate: 'This purchase session has already been used. Please select the product again.',
                already_paid: 'This purchase has already been paid.',
                payment_not_pending: 'This payment request is no longer available. Please contact the store owner.',
                fintar_create_failed: 'Unable to create your QRIS payment right now. Please contact the store owner before trying again.',
                fintar_invalid_response: 'The payment provider returned an invalid QRIS response. Do not make any payment. Please contact the store owner.',
                purchase_state_changed: 'Your purchase state changed while creating the payment. Please contact the store owner.',
                qris_expired: 'The QRIS payment has expired. Please select the product again.',
                qris_not_configured: 'QRIS Live is not configured correctly. Please contact the store owner. No payment was created.',
                qris_below_minimum: 'QRIS payments require a minimum purchase of Rp1.000. Please increase the quantity or choose Pay via LOCK.',
            }

            if (result?.error) {
                clearActiveConfirmation(userId)

                return interaction.editReply({
                    content: `${config.emoji.error} ${errors[result.error] || 'QRIS purchase failed. Please contact the store owner.'}`,
                    embeds: [],
                    components: [],
                    files: [],
                })
            }

            if (!result?.ok || !result.purchase) {
                throw new Error('QRIS service returned an incomplete result')
            }

            clearActiveConfirmation(userId)

            if (result.dmSent && !result.dmTrackingFailed) {
                return interaction.editReply({
                    content: [
                        `${config.emoji.success} **QRIS payment created successfully.**`,
                        `${config.emoji.arrow} Your QR code and payment instructions have been sent to your Discord DM.`,
                    ].join('\n'),
                    embeds: [],
                    components: [],
                    files: [],
                })
            }

            if (result.dmTrackingFailed) {
                return interaction.editReply({
                    content: [
                        `${config.emoji.warning} **QRIS payment created, but DM delivery could not be safely confirmed.**`,
                        '',
                        'Do not create another payment request or make another payment.',
                        `Order ID: \`${transactionId}\``,
                        'Please contact the store owner to verify the payment instructions.',
                    ].join('\n'),
                    embeds: [],
                    components: [],
                    files: [],
                })
            }


            return interaction.editReply({
                content: [
                    `${config.emoji.warning} **QRIS payment created, but delivery could not be confirmed.**`,
                    '',
                    'Do not create another payment request.',
                    `Order ID: \`${transactionId}\``,
                    'Please contact the store owner.',
                ].join('\n'),
                embeds: [],
                components: [],
                files: [],
            })
        }

        clearActiveConfirmation(userId)

        return executePurchase(
            interaction,
            product.productId,
            confirmation.quantity,
            transactionId
        )

    } catch (error) {
        console.error(
            '[PURCHASE HANDLER]',
            transactionId,
            error
        )

        return interaction.editReply({
            content: `${config.emoji.error} An unexpected error occurred while processing your purchase. Do not retry payment or create another order yet. Please contact the store owner with Order ID: \`${transactionId}\`.`,
            embeds: [],
            components: [],
            files: [],
        })
    }
}

module.exports = {
    throttle,
    openSetGrowIdModal,
    openBuyConfirm,
    routeBuyButton
}