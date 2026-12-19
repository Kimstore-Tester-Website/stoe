const { AttachmentBuilder, EmbedBuilder, MessageFlags } = require('discord.js')
const config = require('../config')
const {
    getOrCreateUser,
    setGrowId,
    purchaseProduct
} = require('../services/store')
const Purchase = require('../models/purchase')

const { sendBackupDM } = require('../services/logs')
const { publishPurchaseHistory } = require('../services/purchase_history')
const { consumeCooldown } = require('../services/cooldown')
const { isOwner } = require('../services/access')
const qris = require('../services/qris')
const { formatIDR, formatPriceWithWL } = require('../services/currency')
const Product = require('../models/product')
const {
    openPaymentMethodSelect,
    getActiveConfirmation,
} = require('../services/purchase_flow')

function rejectIfRateLimited(interaction, action) {
    if (isOwner(interaction.member)) return false

    const remaining = consumeCooldown(
        interaction.user.id,
        action
    )

    if (remaining <= 0) return false

    interaction.reply({
        content: `${config.emoji.warning} Please wait **${(remaining / 1000).toFixed(1)}s** before submitting again.`,
        flags: MessageFlags.Ephemeral
    }).catch(console.error)

    return true
}

function buyErrorText(result, productId) {
    const errors = {
        user_not_found: 'User not found.',
        no_growid: 'GrowID is not set! Click the **Set Account** button first.',
        product_not_found: `Product \`${productId}\` is no longer available. Pick another product from the panel.`,
        out_of_stock: `Product **${productId}** is out of stock.`,
        not_enough_stock: `Not enough stock. Available: **${result.available}** item(s).`,
        insufficient_balance: `Insufficient balance. You need **${result.needed}** ${config.emoji.wl}, you have **${result.have}** ${config.emoji.wl}.`,
        invalid_quantity: 'Amount must be a positive whole number within the safe numeric range.',
        invalid_total: 'The total price is outside the supported safe numeric range. Please contact the store owner.',
        duplicate: 'This purchase has already been processed. Your balance will not be charged again.',
        invalid_transaction: 'Invalid purchase session. Please select the product again.',
        rate_unavailable: 'The store exchange rate is unavailable. Please try again later.',
        invalid_price: 'This product has an invalid price. Please contact the store owner.',
    }

    return errors[result.error] || 'Purchase failed, please try again.'
}

async function grantBuyerRolesStrict(interaction, product) {
    try {
        if (
            !interaction.guild ||
            !product.buyerRoleIds ||
            product.buyerRoleIds.length === 0
        ) {
            return null
        }

        const member = await interaction.guild.members.fetch(
            interaction.user.id
        )

        const rolesToAdd = product.buyerRoleIds.filter(
            roleId => !member.roles.cache.has(roleId)
        )

        if (rolesToAdd.length > 0) {
            await member.roles.add(rolesToAdd)
        }

        return null
    } catch (error) {
        return error
    }
}

async function grantBuyerRoles(interaction, product) {
    const error = await grantBuyerRolesStrict(interaction, product)

    if (error) {
        console.error('Failed to add buyer role:', error.message)
    }
}

async function claimPurchaseDelivery(transactionId) {
    return Purchase.findOneAndUpdate(
        {
            transactionId,
            fulfillmentStatus: 'pending',
        },
        {
            $set: {
                fulfillmentStatus: 'delivering',
                deliveryStartedAt: new Date(),
                lastDeliveryError: null,
            },
        },
        { new: true }
    )
}

async function markPurchaseManualReview(transactionId, error, logPrefix) {
    try {
        const result = await Purchase.updateOne(
            {
                transactionId,
                fulfillmentStatus: 'delivering',
            },
            {
                $set: {
                    fulfillmentStatus: 'manual_review',
                    lastDeliveryError: String(
                        error?.message || error || 'Unknown fulfillment error'
                    ).slice(0, 1000),
                },
            }
        )

        if (result.modifiedCount !== 1) {
            console.error(
                `${logPrefix} Failed to persist manual review state:`,
                transactionId
            )
        }
    } catch (dbError) {
        console.error(
            `${logPrefix} Failed to record manual review:`,
            transactionId,
            dbError
        )
    }
}

async function markPurchaseDelivered(transactionId, messageId = null) {
    const update = {
        $set: {
            fulfillmentStatus: 'delivered',
            deliveredAt: new Date(),
            lastDeliveryError: null,
        },
    }

    if (messageId) {
        update.$addToSet = {
            deliveryMessageIds: messageId,
        }
    }

    const result = await Purchase.updateOne(
        {
            transactionId,
            fulfillmentStatus: 'delivering',
        },
        update
    )

    return result.modifiedCount === 1
}

async function finishScriptPurchase(
    interaction,
    user,
    product,
    quantity,
    totalPriceIDR,
    totalPrice
) {
    return interaction.editReply({
        content: [
            `${config.emoji.success} **Purchase Successful!**`,
            `${config.emoji.arrow} Product: **${product.name}**`,
            `${config.emoji.arrow} Total Paid: **${formatPriceWithWL(totalPriceIDR, totalPrice)}**`,
            `${config.emoji.arrow} Remaining Balance: **${user.getFormattedBalance()}**`,
            '',
            `${config.emoji.fire} You have been granted access! Please check channel <#${product.scriptChannelId}> to get your script.`,
        ].join('\n')
    })
}

async function deliverStockPurchase(
    interaction,
    user,
    product,
    items,
    quantity,
    transactionId
) {
    const purchase = await claimPurchaseDelivery(transactionId)

    if (!purchase) {
        const current = await Purchase.findOne({ transactionId })

        if (current?.fulfillmentStatus === 'delivered') {
            return interaction.editReply({
                content: `${config.emoji.warning} This purchase has already been delivered.`
            })
        }

        return interaction.editReply({
            content: `${config.emoji.warning} Your purchase is already being processed or requires manual review. Please contact the store owner. No second delivery has been started.`
        })
    }

    if (
        !Array.isArray(items) ||
        items.length !== quantity ||
        items.some(item => typeof item !== 'string' || !item.length)
    ) {
        await markPurchaseManualReview(
            transactionId,
            'Allocated stock count or content does not match purchase quantity',
            '[DELIVERY]'
        )

        return interaction.editReply({
            content: `${config.emoji.warning} Your payment was processed, but the allocated stock needs manual verification. Please contact the store owner.`
        })
    }

    const fileContent = items.join('\n')
    const buffer = Buffer.from(fileContent, 'utf-8')

    const attachment = new AttachmentBuilder(buffer, {
        name: `${product.productId}_${items.length}items.txt`
    })

    let deliveryMessage
    let deliveredVia = 'dm'

    try {
        deliveryMessage = await interaction.user.send({
            content: [
                `${config.emoji.success} **Purchase Successful!**`,
                `${config.emoji.arrow} Product: **${purchase.productName}**`,
                `${config.emoji.arrow} Amount: **${items.length}x**`,
                `${config.emoji.arrow} Total Paid: **${formatPriceWithWL(purchase.totalPriceIDR, purchase.totalPrice)}**`,
                `${config.emoji.arrow} Remaining Balance: **${user.getFormattedBalance()}**`,
                '',
                `${config.emoji.warning} Save this file, do not share with anyone!`,
            ].join('\n'),
            files: [attachment]
        })
    } catch (error) {
        if (Number(error.code) !== 50007) {
            await markPurchaseManualReview(transactionId, error, '[DELIVERY]')

            console.error(
                '[DELIVERY] Ambiguous DM result:',
                transactionId,
                error
            )

            return interaction.editReply({
                content: `${config.emoji.warning} Your payment was processed, but Discord did not confirm the delivery result. Your purchase has been flagged for manual verification. Please do not retry the purchase.`
            })
        }

        deliveredVia = 'ephemeral'

        try {
            deliveryMessage = await interaction.editReply({
                content: `${config.emoji.warning} Your DMs are closed, so the item is shown here (only visible to you):`,
                files: [attachment]
            })
        } catch (fallbackError) {
            await markPurchaseManualReview(transactionId, fallbackError, '[DELIVERY]')

            console.error(
                '[DELIVERY] Ephemeral fallback failed:',
                transactionId,
                fallbackError
            )

            return
        }
    }

    let recorded

    try {
        recorded = await markPurchaseDelivered(transactionId, deliveryMessage?.id)
    } catch (error) {
        console.error(
            '[DELIVERY] Message sent but status update failed:',
            transactionId,
            error
        )

        return interaction.followUp({
            content: `${config.emoji.warning} Your item was sent, but the delivery record could not be updated. Please contact the store owner and do not retry the purchase.`,
            flags: MessageFlags.Ephemeral
        }).catch(console.error)
    }

    if (!recorded) {
        console.error(
            '[DELIVERY] Message sent but purchase state was not updated:',
            transactionId
        )

        return interaction.followUp({
            content: `${config.emoji.warning} Your item was sent, but its delivery status needs manual verification. Please contact the store owner and do not retry the purchase.`,
            flags: MessageFlags.Ephemeral
        }).catch(console.error)
    }

    await publishPurchaseHistory(interaction.client, purchase).catch(error => {
        console.error('[PURCHASE HISTORY] LOCK log failed:', transactionId, error)
    })

    const backupAttachment = new AttachmentBuilder(
        buffer,
        {
            name: `${product.productId}_${items.length}items.txt`
        }
    )

    await sendBackupDM(
        interaction.client,
        [
            `${config.emoji.crown} **Purchase Backup** ${config.emoji.crown}`,
            '',
            `${config.emoji.arrow} User: <@${user.discordId}>`,
            `${config.emoji.arrow} Product: **${purchase.productName}**`,
            `${config.emoji.arrow} Quantity: **${quantity}**`,
            `${config.emoji.arrow} Total: **${formatPriceWithWL(purchase.totalPriceIDR, purchase.totalPrice)}**`,
        ].join('\n'),
        [backupAttachment]
    )

    if (deliveredVia === 'ephemeral') {
        return
    }

    return interaction.editReply({
        content: `${config.emoji.success} Purchase of **${quantity}x ${product.name}** successful! Items have been sent to your DMs.`
    })
}

async function fulfillScriptPurchase(
    interaction,
    user,
    product,
    quantity,
    transactionId
) {
    const purchase = await claimPurchaseDelivery(transactionId)

    if (!purchase) {
        const current = await Purchase.findOne({ transactionId })

        if (current?.fulfillmentStatus === 'delivered') {
            return interaction.editReply({
                content: `${config.emoji.warning} This purchase has already been processed. No access has been granted again.`
            })
        }

        return interaction.editReply({
            content: `${config.emoji.warning} Your purchase is already being processed or requires manual review. Please contact the store owner. No access has been granted again.`
        })
    }

    const roleError = await grantBuyerRolesStrict(interaction, product)

    if (roleError) {
        await markPurchaseManualReview(transactionId, roleError, '[SCRIPT FULFILLMENT]')

        console.error(
            '[SCRIPT FULFILLMENT] Role grant failed:',
            transactionId,
            roleError
        )

        return interaction.editReply({
            content: `${config.emoji.warning} Your payment was processed, but the access role could not be granted. The store owner will complete your access manually. Please do not retry the purchase.`
        })
    }

    let recorded

    try {
        recorded = await markPurchaseDelivered(transactionId)
    } catch (error) {
        console.error(
            '[SCRIPT FULFILLMENT] Access granted but status update failed:',
            transactionId,
            error
        )

        return interaction.followUp({
            content: `${config.emoji.warning} Your access was granted, but the delivery record could not be updated. Please contact the store owner and do not retry the purchase.`,
            flags: MessageFlags.Ephemeral
        }).catch(console.error)
    }

    if (!recorded) {
        console.error(
            '[SCRIPT FULFILLMENT] Access granted but purchase state was not updated:',
            transactionId
        )

        return interaction.followUp({
            content: `${config.emoji.warning} Your access was granted, but its status needs manual verification. Please contact the store owner and do not retry the purchase.`,
            flags: MessageFlags.Ephemeral
        }).catch(console.error)
    }

    await publishPurchaseHistory(interaction.client, purchase).catch(error => {
        console.error('[PURCHASE HISTORY] LOCK script log failed:', transactionId, error)
    })

    return finishScriptPurchase(
        interaction,
        user,
        product,
        quantity,
        purchase.totalPriceIDR,
        purchase.totalPrice
    )
}

async function executePurchase(
    interaction,
    productId,
    quantity,
    transactionId
) {
    await getOrCreateUser(
        interaction.user.id,
        interaction.user.tag
    )

    const result = await purchaseProduct(
        interaction.user.id,
        productId,
        quantity,
        transactionId
    )

    if (result.error) {
        return interaction.editReply({
            content: `${config.emoji.error} ${buyErrorText(result, productId)}`
        })
    }

    const { user, product, items, totalPrice, totalPriceIDR } = result

    if (product.isScript) {
        return fulfillScriptPurchase(
            interaction,
            user,
            product,
            quantity,
            transactionId
        )
    }

    await grantBuyerRoles(interaction, product)

    return deliverStockPurchase(
        interaction,
        user,
        product,
        items,
        quantity,
        transactionId
    )
}

async function handleBuyModal(interaction) {
    if (rejectIfRateLimited(interaction, 'modal_buy')) {
        return
    }

    const match = interaction.customId.match(
        /^modal_buy_(\d+)_(.+)$/
    )   

    if (!match) {
        return interaction.reply({
            content: `${config.emoji.error} Invalid purchase session. Please select the product again.`,
            flags: MessageFlags.Ephemeral
        })
    }   

    const transactionId = match[1]
    const productId = match[2]
        .toLowerCase()
        .trim()

    const quantityText = interaction.fields
        .getTextInputValue('buy_amount')
        .trim()

    const quantity = Number(quantityText)

    if (
        !/^\d+$/.test(quantityText) ||
        !Number.isSafeInteger(quantity) ||
        quantity < 1
    ) {
        return interaction.reply({
            content: `${config.emoji.error} Amount must be a number and at least 1.`,
            flags: MessageFlags.Ephemeral
        })
    }

    const product = await Product.findOne({
        productId,
        active: true,
    })  

    if (!product) {
        return interaction.reply({
            content: `${config.emoji.error} That product is no longer available. Pick another product from the panel.`,
            flags: MessageFlags.Ephemeral,
        })
    }   

    return openPaymentMethodSelect(
        interaction,
        product,
        quantity,
        transactionId
    )
}

async function handleSetGrowIdModal(interaction) {
    if (rejectIfRateLimited(interaction, 'modal_setgrowid')) {
        return
    }

    const growId = interaction.fields
        .getTextInputValue('growid_input')
        .trim()

    if (!growId) {
        return interaction.reply({
            content: `${config.emoji.error} GrowID is required.`,
            flags: MessageFlags.Ephemeral
        })
    }

    await getOrCreateUser(
        interaction.user.id,
        interaction.user.tag
    )

    const result = await setGrowId(
        interaction.user.id,
        growId
    )

    if (result?.error === 'growid_taken') {
        return interaction.reply({
            content: `${config.emoji.error} This GrowID is already registered to another account.`,
            flags: MessageFlags.Ephemeral
        })
    }

    if (result?.error || !result) {
        return interaction.reply({
            content: `${config.emoji.error} Failed to register your GrowID. Please try again or contact the owner.`,
            flags: MessageFlags.Ephemeral
        })
    }

    const purchaseMatch = interaction.customId.match(
        /^modal_setgrowid_purchase_(\d{17,20})$/
    )

    if (purchaseMatch) {
        const confirmation = getActiveConfirmation(interaction.user.id)

        if (confirmation?.transactionId === purchaseMatch[1]) {
            return interaction.reply({
                content: `${config.emoji.success} GrowID has been successfully set to **${result.growId}**. Return to your purchase confirmation and click **Confirm Purchase** again. No payment has been created yet.`,
                flags: MessageFlags.Ephemeral,
            })
        }
    }

    return interaction.reply({
        content: `${config.emoji.success} GrowID has been successfully set to **${result.growId}**.`,
        flags: MessageFlags.Ephemeral
    })
}

async function handleQrisModal(interaction) {
    if (rejectIfRateLimited(interaction, 'modal_qris')) {
        return
    }

    const user = await getOrCreateUser(
        interaction.user.id,
        interaction.user.tag
    )

    const result = await qris.createRequest(
        user,
        interaction.fields.getTextInputValue('qris_amount')
    )

    if (result.error === 'too_small') {
        return interaction.reply({
            content: `${config.emoji.warning} Minimum QRIS top up is **${formatIDR(result.minimum)}**.`,
            flags: MessageFlags.Ephemeral,
        })
    }

    const errors = {
        invalid_amount: 'Invalid amount. Use whole IDR, for example `50000`.',
        no_growid: 'Set your GrowID first (Register Account), then request a QRIS top up again.',
        qris_not_configured: 'QRIS payment is not available right now. Use the world deposit instead.',
        rate_off: 'QRIS payment is not available right now. Use the world deposit instead.',
    }

    if (result.error) {
        return interaction.reply({
            content: `${config.emoji.error} ${errors[result.error] || 'QRIS request failed. Try again later.'}`,
            flags: MessageFlags.Ephemeral,
        })
    }

    const { request, creditWL } = result

    const embed = new EmbedBuilder()
        .setColor(config.colors.info)
        .setTitle('QRIS Payment')
        .setDescription([
            `${config.emoji.arrow} Request ID: **${request.transactionId}**`,
            `${config.emoji.arrow} GrowID: **${request.growId}**`,
            `${config.emoji.arrow} Amount to pay: **${formatIDR(request.amountOriginal)}**`,
            `${config.emoji.arrow} Balance you get: **${creditWL} ${config.emoji.wl}**`,
            '',
            `${config.emoji.warning} Scan the QRIS image below and pay the EXACT amount above, then wait for owner approval. Your balance updates automatically once approved.`,
            `${config.emoji.warning} Do NOT pay twice for the same Request ID. Keep this message until your balance arrives.`,
        ].join('\n'))
        .setImage(qris.qrisImageUrl())

    return interaction.reply({
        embeds: [embed],
        flags: MessageFlags.Ephemeral,
    })
}

const MODALS = {
    modal_setgrowid: handleSetGrowIdModal,
    modal_qris: handleQrisModal,
}

async function handleModal(interaction) {
    if (interaction.customId.startsWith('modal_buy_')) {
        return handleBuyModal(interaction)
    }

    if (interaction.customId.startsWith('modal_setgrowid_purchase_')) {
        return handleSetGrowIdModal(interaction)
    }

    const handler = MODALS[interaction.customId]

    if (handler) {
        return handler(interaction)
    }
}

module.exports = handleModal
module.exports.executePurchase = executePurchase
