const {
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle,
    ActionRowBuilder,
    MessageFlags,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
} = require('discord.js')
const path = require('node:path')

const config = require('../config')
const settings = require('../services/settings')
const Product = require('../models/product')
const ScriptAccess = require('../models/script_access')
const LicenseEntitlement = require('../models/license_entitlement')
const LicenseTransferPayment = require('../models/license_transfer_payment')

const {
    getScriptProduct,
    assertBuyerRole,
    getBuyerScriptContext,
    LicenseError,
} = require('../services/license')
const { addFreeLicense } = require('../services/license_free_add')
const { changeLicenseWithLock } = require('../services/license_transfer_lock')
const { createLicenseTransferQris } = require('../services/license_transfer_qris')
const { resetSelectMessage } = require('../services/interaction')
const { logLicenseActivity } = require('../services/license_logs')
const { formatProductPrice } = require('../services/currency')
const {
    buildBuyerManagement,
    buildBuyerPanelPayload,
    refreshBuyerLicensePanel,
} = require('../services/license_buyer_ui')

function productIdFrom(customId, prefix) {
    return customId.slice(prefix.length).trim().toLowerCase()
}

async function getMember(interaction) {
    if (!interaction.guild) {
        throw new LicenseError('GUILD_REQUIRED', 'Use this panel inside the Store Discord server.')
    }

    return interaction.guild.members.fetch({
        user: interaction.user.id,
        force: true,
    })
}

async function openBuyerProduct(interaction) {
    const productId = String(interaction.values?.[0] || '')

    if (productId === 'licenseIdentity_none') {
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
        licenseIdentity: { $type: 'string' },
    }).lean()

    const [entitlement, activeRequest] = await Promise.all([
        LicenseEntitlement.findOne({
            discordId: interaction.user.id,
        }).lean(),
        LicenseTransferPayment.findOne({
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

async function sendLicenseGetter(interaction, kind, productId) {
    const labels = {
        add: 'register your License Identity',
        lock: 'change your License Identity',
        qris: 'change your License Identity',
    }

    const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
            .setCustomId(`licenseIdentity_buyer_getter_continue_${kind}_${productId}`)
            .setLabel('I Have Run the Script')
            .setStyle(ButtonStyle.Success)
    )

    return interaction.reply({
        content: [
            `${config.emoji.verify} **Get Your License Identity**`,
            '',
            '1. Download the attached `license_getter.lua` file.',
            '2. Run the script using your **Lucifer Executor**.',
            '3. Open **Lucifer WinConsole** and copy the 64-character SHA-256 License Identity printed by the script.',
            '4. Click **I Have Run the Script** below and paste the copied identity.',
            '',
            `${config.emoji.arrow} This identity will be used to ${labels[kind]}.`,
        ].join('\n'),
        files: [
            new AttachmentBuilder(
                path.join(__dirname, '../../assets/license_getter.lua'),
                { name: 'license_getter.lua' }
            ),
        ],
        components: [row],
        flags: MessageFlags.Ephemeral,
    })
}

function openLicenseModal(interaction, kind, productId) {
    const labels = {
        add: 'Enter your License Identity (SHA-256)',
        lock: 'Enter your new License Identity (SHA-256)',
        qris: 'Enter your new License Identity (SHA-256)',
    }

    const modal = new ModalBuilder()
        .setCustomId(`licenseIdentity_buyer_modal_${kind}_${productId}`)
        .setTitle(kind === 'add' ? 'Register License Identity' : 'Change License Identity')
        .addComponents(
            new ActionRowBuilder().addComponents(
                new TextInputBuilder()
                    .setCustomId('licenseIdentity_value')
                    .setLabel(labels[kind])
                    .setStyle(TextInputStyle.Short)
                    .setMinLength(8)
                    .setMaxLength(256)
                    .setRequired(true)
                    .setPlaceholder('Enter your License Identity (SHA-256)')
            )
        )

    return interaction.showModal(modal)
}

function errorMessage(error) {
    const messages = {
        INVALID_LICENSE_IDENTITY: 'The License Identity must be a 64-character lowercase SHA-256 digest.',
        SCRIPT_NOT_FOUND: 'Script Product was not found.',
        ROLE_NOT_CONFIGURED: 'The Script Product buyer role is not configured. Contact the Store Owner.',
        MISSING_SCRIPT_ROLE: 'You do not have the required buyer role for this Script Product.',
        ORIGINAL_PURCHASE_NOT_FOUND: 'No valid paid and delivered purchase was found for this Script Product.',
        SCRIPT_ACCESS_ALREADY_EXISTS: 'Your License Identity is already registered for this Script Product.',
        FREE_ADD_ALREADY_USED: 'Your lifetime Free Add has already been used.',
        LICENSE_ALREADY_REGISTERED: 'This License Identity is already registered to another buyer for this Script Product.',
        LICENSE_NOT_REGISTERED: 'No active License Identity is registered for this Script Product.',
        SAME_LICENSE: 'The new License Identity is identical to your current License Identity.',
        INSUFFICIENT_BALANCE: 'Your balance is insufficient.',
        ACTIVE_REQUEST_EXISTS: 'A License Identity change request is already active. Wait for it to finish.',
        INVALID_REQUEST_ID: 'The request could not be validated. Please try again.',
        RATE_UNAVAILABLE: 'The store exchange rate is unavailable. Contact the Store Owner.',
    }

    return messages[error?.code] || error?.message || 'License Identity request failed. Contact the Store Owner.'
}

async function submitBuyerLicenseModal(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral })

    const match = interaction.customId.match(
        /^licenseIdentity_buyer_modal_(add|lock|qris)_(.+)$/
    )

    if (!match) {
        return interaction.editReply('Invalid LICENSE request.')
    }

    const [, kind, productId] = match
    const licenseIdentity = interaction.fields.getTextInputValue('licenseIdentity_value').trim()

    try {
        const member = await getMember(interaction)
        const product = await getScriptProduct(productId)
        assertBuyerRole(member, product)

        if (kind === 'add') {
            const result = await addFreeLicense({
                discordId: interaction.user.id,
                productId: product.productId,
                member,
                licenseIdentity,
            })

            await refreshBuyerLicensePanel(interaction.client, interaction.guild?.id)

            await logLicenseActivity(interaction.client, {
                action: 'ADD',
                actorType: 'Buyer',
                actorId: interaction.user.id,
                discordId: interaction.user.id,
                productId: product.productId,
                licenseIdentity,
                paymentMethod: 'FREE',
                taxRate: 0,
                status: 'SUCCESS',
            })

            return interaction.editReply(
                `${config.emoji.success} Your License Identity has been registered successfully. Lifetime Free Add has now been used.`
            )
        }

        if (kind === 'lock') {
            const result = await changeLicenseWithLock({
                discordId: interaction.user.id,
                productId: product.productId,
                member,
                newLicenseIdentity: licenseIdentity,
                interactionId: interaction.id,
            })

            await refreshBuyerLicensePanel(interaction.client, interaction.guild?.id)

            await logLicenseActivity(interaction.client, {
                action: 'CHANGE',
                actorType: 'Buyer',
                actorId: interaction.user.id,
                discordId: interaction.user.id,
                productId: product.productId,
                licenseIdentity,
                paymentMethod: 'LOCK',
                taxRate: 0.3,
                changePriceIDR: result.changePriceIDR,
                status: 'SUCCESS',
            })

            return interaction.editReply(
                `${config.emoji.success} License Identity changed successfully.\n${config.emoji.arrow} Deducted: **${formatProductPrice(result.changePriceIDR, settings.getSync('gtid_buy_rate_dl', 0))}**.`
            )
        }

        const result = await createLicenseTransferQris(
            interaction,
            product.productId,
            licenseIdentity,
            member
        )

        if (result.error) {
            const errors = {
                qris_not_configured: 'QRIS Live is not configured. Contact the Store Owner.',
                licenseIdentity_not_registered: 'No active License Identity is registered for this Script Product.',
                same_licenseIdentity: 'The new License Identity is identical to your current License Identity.',
                active_payment_exists: 'A License Identity change payment is already active. Check your Discord DMs.',
                payment_not_pending: 'This payment request is no longer pending.',
                fintar_create_failed: 'The payment request outcome is uncertain. Reopen the Buyer Control Panel and use Resume QRIS. Do not create a second payment.',
                fintar_invalid_response: 'The payment provider returned an invalid response. Do not make a payment. Contact the Store Owner.',
                payment_state_changed: 'The payment state changed. Contact the Store Owner before trying again.',
                qris_expired: 'The QRIS payment has expired. Open the panel again to start a new request.',
                licenseIdentity_state_changed: 'Your current License Identity changed while this request was being created.',
                no_growid: 'Set your GrowID in the Store first before using QRIS.',
                duplicate: 'This interaction has already been processed.',
            }

            return interaction.editReply(
                `${config.emoji.error} ${errors[result.error] || 'QRIS request failed. Contact the Store Owner.'}`
            )
        }

        if (!result.dmSent) {
            return interaction.editReply(
                `${config.emoji.warning} QRIS request was created, but the payment DM could not be confirmed. Check your DMs before trying again. Order ID: \`${result.request.transactionId}\``
            )
        }

        return interaction.editReply(
            `${config.emoji.success} QRIS payment created.\n${config.emoji.arrow} Check your Discord DMs for the QR code. Your current License Identity remains active until payment is verified.`
        )
    } catch (error) {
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

        const request = await LicenseTransferPayment.findOne({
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

        const result = await createLicenseTransferQris(
            interaction,
            product.productId,
            request.newLicenseIdentity,
            member
        )

        if (result.error) {
            const errors = {
                fintar_create_failed: 'Fintar could not confirm the original request yet. You can safely use Resume QRIS again later.',
                fintar_invalid_response: 'The provider response requires Owner review. Do not create another payment.',
                qris_expired: 'The QRIS session has expired. Wait for payment reconciliation before starting another request.',
                payment_state_changed: 'The payment state changed. Refresh the panel and contact the Store Owner if needed.',
                active_payment_exists: 'Another License Identity payment is active. Do not create a second payment.',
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

async function handleLicenseInteraction(interaction) {
    try {
        if (interaction.isStringSelectMenu() && interaction.customId === 'licenseIdentity_buyer_product') {
            return await openBuyerProduct(interaction)
        }

        if (interaction.isButton()) {
            const getterMatch = interaction.customId.match(
                /^licenseIdentity_buyer_getter_continue_(add|lock|qris)_(.+)$/
            )

            if (getterMatch) {
                const [, kind, productId] = getterMatch
                return openLicenseModal(interaction, kind, productId)
            }
            if (interaction.customId.startsWith('licenseIdentity_buyer_add_')) {
                return sendLicenseGetter(
                    interaction,
                    'add',
                    productIdFrom(interaction.customId, 'licenseIdentity_buyer_add_')
                )
            }

            if (interaction.customId.startsWith('licenseIdentity_buyer_change_lock_')) {
                return sendLicenseGetter(
                    interaction,
                    'lock',
                    productIdFrom(interaction.customId, 'licenseIdentity_buyer_change_lock_')
                )
            }

            if (interaction.customId.startsWith('licenseIdentity_buyer_change_qris_')) {
                return sendLicenseGetter(
                    interaction,
                    'qris',
                    productIdFrom(interaction.customId, 'licenseIdentity_buyer_change_qris_')
                )
            }

            if (interaction.customId.startsWith('licenseIdentity_buyer_resume_qris_')) {
                return resumeBuyerQris(
                    interaction,
                    productIdFrom(interaction.customId, 'licenseIdentity_buyer_resume_qris_')
                )
            }
        }

        if (
            interaction.isModalSubmit() &&
            interaction.customId.startsWith('licenseIdentity_buyer_modal_')
        ) {
            return await submitBuyerLicenseModal(interaction)
        }
    } catch (error) {
        console.error('[LICENSE BUYER PANEL] Error:', error)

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
    handleLicenseInteraction,
}
