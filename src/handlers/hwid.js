const {
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ActionRowBuilder,
    MessageFlags,
} = require('discord.js')

const config = require('../config')
const Product = require('../models/product')
const ScriptAccess = require('../models/script_access')
const HwidEntitlement = require('../models/hwid_entitlement')
const HwidChangePayment = require('../models/hwid_change_payment')

const {
    getScriptProduct,
    assertBuyerRole,
    getBuyerScriptContext,
    HwidError,
} = require('../services/hwid')
const { addFreeHwid } = require('../services/hwid_free_add')
const { changeHwidWithLock } = require('../services/hwid_change_lock')
const { createHwidChangeQris } = require('../services/hwid_change_qris')
const { resetSelectMessage } = require('../services/interaction')
const { logHwidActivity } = require('../services/hwid_logs')
const {
    buildBuyerManagement,
    buildBuyerPanelPayload,
    refreshBuyerHwidPanel,
} = require('../services/hwid_buyer_ui')

function productIdFrom(customId, prefix) {
    return customId.slice(prefix.length).trim().toLowerCase()
}

async function getMember(interaction) {
    if (!interaction.guild) {
        throw new HwidError('GUILD_REQUIRED', 'Use this panel inside the Store Discord server.')
    }

    return interaction.guild.members.fetch({
        user: interaction.user.id,
        force: true,
    })
}

async function openBuyerProduct(interaction) {
    const productId = String(interaction.values?.[0] || '')

    if (productId === 'hwid_none') {
        return interaction.reply({
            content: 'There are no active Script Products.',
            flags: MessageFlags.Ephemeral,
        })
    }

    const member = await getMember(interaction)
    const context = await getBuyerScriptContext(
        interaction.user.id,
        productId,
        member
    )
    const product = context.product

    const access = await ScriptAccess.findOne({
        discordId: interaction.user.id,
        productId: product.productId,
        hwidNormalized: { $type: 'string' },
    }).lean()

    const [entitlement, activeRequest] = await Promise.all([
        HwidEntitlement.findOne({
            discordId: interaction.user.id,
        }).lean(),
        HwidChangePayment.findOne({
            discordId: interaction.user.id,
            productId: product.productId,
            $or: [
                { activeRequestKey: { $type: 'string' } },
                {
                    applicationStatus: 'manual_review',
                    manualReviewResolvedAt: null,
                    paymentStatus: { $in: ['pending', 'paid', 'expired', 'failed'] },
                },
            ],
        }).sort({ createdAt: -1 }).lean(),
    ])

    await interaction.message.edit(await buildBuyerPanelPayload())

    return interaction.reply({
        ...buildBuyerManagement(product, access, entitlement, activeRequest),
        flags: MessageFlags.Ephemeral,
    })
}

function openHwidModal(interaction, kind, productId) {
    const labels = {
        add: 'Enter your HWID',
        lock: 'Enter your new HWID',
        qris: 'Enter your new HWID',
    }

    const modal = new ModalBuilder()
        .setCustomId(`hwid_buyer_modal_${kind}_${productId}`)
        .setTitle(kind === 'add' ? 'Register HWID' : 'Change HWID')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('hwid_value')
                    .setLabel(labels[kind])
                    .setStyle(TextInputStyle.Short)
                    .setMinLength(8)
                    .setMaxLength(256)
                    .setRequired(true)
                    .setPlaceholder('Enter your HWID')
            )
        )

    return interaction.showModal(modal)
}

function errorMessage(error) {
    const messages = {
        INVALID_HWID: 'The HWID format is invalid.',
        SCRIPT_NOT_FOUND: 'Script Product was not found.',
        ROLE_NOT_CONFIGURED: 'The Script Product buyer role is not configured. Contact the Store Owner.',
        MISSING_SCRIPT_ROLE: 'You do not have the required buyer role for this Script Product.',
        ORIGINAL_PURCHASE_NOT_FOUND: 'No valid paid and delivered purchase was found for this Script Product.',
        SCRIPT_ACCESS_ALREADY_EXISTS: 'Your HWID is already registered for this Script Product.',
        FREE_ADD_ALREADY_USED: 'Your lifetime Free Add has already been used.',
        HWID_ALREADY_REGISTERED: 'This HWID is already registered to another buyer for this Script Product.',
        HWID_NOT_REGISTERED: 'No active HWID is registered for this Script Product.',
        SAME_HWID: 'The new HWID is identical to your current HWID.',
        INSUFFICIENT_BALANCE: 'Your Kim Store balance is insufficient.',
        ACTIVE_REQUEST_EXISTS: 'An HWID Change request is already active. Wait for it to finish.',
        INVALID_REQUEST_ID: 'The request could not be validated. Please try again.',
    }

    return messages[error?.code] || error?.message || 'HWID request failed. Contact the Store Owner.'
}

async function submitBuyerHwidModal(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral })

    const match = interaction.customId.match(
        /^hwid_buyer_modal_(add|lock|qris)_(.+)$/
    )

    if (!match) {
        return interaction.editReply('Invalid HWID request.')
    }

    const [, kind, productId] = match
    const hwid = interaction.fields.getTextInputValue('hwid_value').trim()

    try {
        const member = await getMember(interaction)
        const product = await getScriptProduct(productId)
        assertBuyerRole(member, product)

        if (kind === 'add') {
            const result = await addFreeHwid({
                discordId: interaction.user.id,
                productId: product.productId,
                member,
                hwid,
            })

            await refreshBuyerHwidPanel(interaction.client, interaction.guild?.id)

            await logHwidActivity(interaction.client, {
                action: 'ADD',
                actorType: 'Buyer',
                actorId: interaction.user.id,
                discordId: interaction.user.id,
                productId: product.productId,
                hwid,
                paymentMethod: 'FREE',
                taxRate: 0,
                status: 'SUCCESS',
            })

            return interaction.editReply(
                `${config.emoji.success} Your HWID has been registered successfully. Lifetime Free Add has now been used.`
            )
        }

        if (kind === 'lock') {
            const result = await changeHwidWithLock({
                discordId: interaction.user.id,
                productId: product.productId,
                member,
                newHwid: hwid,
                interactionId: interaction.id,
            })

            await refreshBuyerHwidPanel(interaction.client, interaction.guild?.id)

            await logHwidActivity(interaction.client, {
                action: 'CHANGE',
                actorType: 'Buyer',
                actorId: interaction.user.id,
                discordId: interaction.user.id,
                productId: product.productId,
                hwid,
                paymentMethod: 'LOCK',
                taxRate: 0.3,
                changePriceIDR: result.changePriceIDR,
                status: 'SUCCESS',
            })

            return interaction.editReply(
                `${config.emoji.success} HWID changed successfully. ${config.emoji.arrow} Deducted: **${result.changePriceIDR.toLocaleString('id-ID')} IDR**.`
            )
        }

        const result = await createHwidChangeQris(
            interaction,
            product.productId,
            hwid,
            member
        )

        if (result.error) {
            await logHwidActivity(interaction.client, {
                action: 'CHANGE REQUEST',
                actorType: 'Buyer',
                actorId: interaction.user.id,
                discordId: interaction.user.id,
                productId: product.productId,
                hwid,
                paymentMethod: 'QRIS',
                taxRate: 0.3,
                status: result.error === 'fintar_create_failed'
                    ? 'UNCERTAIN'
                    : result.error === 'fintar_invalid_response'
                        ? 'MANUAL REVIEW'
                        : 'FAILED',
                reason: result.error,
            })

            const errors = {
                qris_not_configured: 'QRIS Live is not configured. Contact the Store Owner.',
                hwid_not_registered: 'No active HWID is registered for this Script Product.',
                same_hwid: 'The new HWID is identical to your current HWID.',
                active_payment_exists: 'An HWID Change payment is already active. Check your Discord DMs.',
                payment_not_pending: 'This payment request is no longer pending.',
                fintar_create_failed: 'The payment request outcome is uncertain. Reopen the Buyer Control Panel and use Resume QRIS. Do not create a second payment.',
                fintar_invalid_response: 'The payment provider returned an invalid response. Do not make a payment. Contact the Store Owner.',
                payment_state_changed: 'The payment state changed. Contact the Store Owner before trying again.',
                qris_expired: 'The QRIS payment has expired. Open the panel again to start a new request.',
                hwid_state_changed: 'Your current HWID changed while this request was being created.',
                no_growid: 'Set your GrowID in the Store first before using QRIS.',
                duplicate: 'This interaction has already been processed.',
            }

            return interaction.editReply(
                `${config.emoji.error} ${errors[result.error] || 'QRIS request failed. Contact the Store Owner.'}`
            )
        }

        await logHwidActivity(interaction.client, {
            action: 'CHANGE REQUEST',
            actorType: 'Buyer',
            actorId: interaction.user.id,
            discordId: interaction.user.id,
            productId: product.productId,
            hwid,
            paymentMethod: 'QRIS',
            taxRate: 0.3,
            changePriceIDR: result.request?.changePriceIDR,
            status: result.dmSent ? 'PENDING' : 'PENDING DM UNCONFIRMED',
        })

        if (!result.dmSent) {
            return interaction.editReply(
                `${config.emoji.warning} QRIS request was created, but the payment DM could not be confirmed. Check your DMs before trying again. Order ID: \`${result.request.transactionId}\``
            )
        }

        return interaction.editReply(
            `${config.emoji.success} QRIS payment created. Check your Discord DMs for the QR code and payment instructions. Your current HWID remains active until payment is verified.`
        )
    } catch (error) {
        await logHwidActivity(interaction.client, {
            action: kind === 'add' ? 'ADD' : 'CHANGE REQUEST',
            actorType: 'Buyer',
            actorId: interaction.user.id,
            discordId: interaction.user.id,
            productId,
            hwid,
            paymentMethod: kind === 'add' ? 'FREE' : kind === 'lock' ? 'LOCK' : 'QRIS',
            taxRate: kind === 'add' ? 0 : 0.3,
            status: 'FAILED',
            reason: error.message,
        })

        return interaction.editReply(
            `${config.emoji.error} ${errorMessage(error)}`
        )
    }
}


async function resumeBuyerQris(interaction, productId) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral })

    try {
        const member = await getMember(interaction)
        const product = await getScriptProduct(productId)
        assertBuyerRole(member, product)

        const request = await HwidChangePayment.findOne({
            discordId: interaction.user.id,
            productId: product.productId,
            paymentMethod: 'qris',
            paymentStatus: 'pending',
            applicationStatus: 'pending',
            activeRequestKey: { $type: 'string' },
        }).sort({ createdAt: -1 })

        if (!request) {
            return interaction.editReply(
                `${config.emoji.warning} There is no resumable QRIS request. Refresh the Buyer Control Panel.`
            )
        }

        const result = await createHwidChangeQris(
            interaction,
            product.productId,
            request.newHwidNormalized,
            member
        )

        if (result.error) {
            await logHwidActivity(interaction.client, {
                action: 'CHANGE REQUEST RESUME',
                actorType: 'Buyer',
                actorId: interaction.user.id,
                discordId: interaction.user.id,
                productId: product.productId,
                hwid: request.newHwidNormalized,
                paymentMethod: 'QRIS',
                taxRate: request.taxRate,
                changePriceIDR: request.changePriceIDR,
                status: result.error === 'fintar_create_failed'
                    ? 'UNCERTAIN'
                    : result.error === 'fintar_invalid_response'
                        ? 'MANUAL REVIEW'
                        : result.error === 'qris_expired'
                            ? 'EXPIRED PENDING RECONCILIATION'
                            : 'FAILED',
                reason: result.error,
            })

            const errors = {
                fintar_create_failed: 'Fintar could not confirm the original request yet. You can safely use Resume QRIS again later.',
                fintar_invalid_response: 'The provider response requires Owner review. Do not create another payment.',
                qris_expired: 'The QRIS session has expired. Wait for payment reconciliation before starting another request.',
                payment_state_changed: 'The payment state changed. Refresh the panel and contact the Store Owner if needed.',
                active_payment_exists: 'Another HWID payment is active. Do not create a second payment.',
            }

            return interaction.editReply(
                `${config.emoji.warning} ${errors[result.error] || 'The QRIS request could not be resumed. Contact the Store Owner.'}`
            )
        }

        if (!result.dmSent) {
            return interaction.editReply(
                `${config.emoji.warning} The request is still active, but the DM could not be confirmed. Check your DMs before retrying. Order ID: \`${result.request.transactionId}\``
            )
        }

        return interaction.editReply(
            `${config.emoji.success} Your original QRIS request is ready. Check your Discord DMs. No second payment request was created.`
        )
    } catch (error) {
        return interaction.editReply(
            `${config.emoji.error} ${errorMessage(error)}`
        )
    }
}

async function handleHwidInteraction(interaction) {
    try {
        if (interaction.isStringSelectMenu() && interaction.customId === 'hwid_buyer_product') {
            return await openBuyerProduct(interaction)
        }

        if (interaction.isButton()) {
            if (interaction.customId.startsWith('hwid_buyer_add_')) {
                return openHwidModal(
                    interaction,
                    'add',
                    productIdFrom(interaction.customId, 'hwid_buyer_add_')
                )
            }

            if (interaction.customId.startsWith('hwid_buyer_change_lock_')) {
                return openHwidModal(
                    interaction,
                    'lock',
                    productIdFrom(interaction.customId, 'hwid_buyer_change_lock_')
                )
            }

            if (interaction.customId.startsWith('hwid_buyer_change_qris_')) {
                return openHwidModal(
                    interaction,
                    'qris',
                    productIdFrom(interaction.customId, 'hwid_buyer_change_qris_')
                )
            }

            if (interaction.customId.startsWith('hwid_buyer_resume_qris_')) {
                return resumeBuyerQris(
                    interaction,
                    productIdFrom(interaction.customId, 'hwid_buyer_resume_qris_')
                )
            }
        }

        if (
            interaction.isModalSubmit() &&
            interaction.customId.startsWith('hwid_buyer_modal_')
        ) {
            return await submitBuyerHwidModal(interaction)
        }
    } catch (error) {
        console.error('[HWID BUYER PANEL] Error:', error)

        const message = `${config.emoji.error} ${errorMessage(error)}`

        if (interaction.deferred || interaction.replied) {
            return interaction.editReply(message).catch(() => {})
        }

        return interaction.reply({
            content: message,
            flags: MessageFlags.Ephemeral,
        }).catch(() => {})
    } finally {
        if (interaction.isStringSelectMenu?.()) {
            await resetSelectMessage(interaction)
        }
    }
}

module.exports = {
    handleHwidInteraction,
}
