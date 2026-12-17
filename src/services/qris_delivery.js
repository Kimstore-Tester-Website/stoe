
const { AttachmentBuilder } = require('discord.js')

const config = require('../config')
const Purchase = require('../models/purchase')
const { sendBackupDM } = require('./logs')
const {
    updateQrisDmStatus,
} = require('./qris_dm_status')

async function markManualReview(purchase, error) {
    const message = String(
        error?.message || error || 'Unknown delivery error'
    ).slice(0, 1000)

    const result = await Purchase.updateOne(
        {
            _id: purchase._id,
            fulfillmentStatus: 'delivering',
        },
        {
            $set: {
                fulfillmentStatus: 'manual_review',
                lastDeliveryError: message,
            },
        }
    )

    if (result.modifiedCount !== 1) {
        const current = await Purchase.findById(purchase._id)

        if (!current) {
            throw new Error(
                'Purchase disappeared while marking manual review'
            )
        }

        if (
            current.fulfillmentStatus === 'manual_review' ||
            current.fulfillmentStatus === 'delivered' ||
            current.fulfillmentStatus === 'compensated'
        ) {
            return {
                updated: false,
                status: current.fulfillmentStatus,
            }
        }

        throw new Error(
            `Failed to persist manual review. Current status: ${current.fulfillmentStatus}`
        )
    }

    await updateQrisDmStatus(
        purchase.client,
        purchase,
        'manual_review'
    )

    await sendBackupDM(
        purchase.client,
        [
            '**QRIS DELIVERY NEEDS MANUAL REVIEW**',
            `Transaction: ${purchase.transactionId}`,
            `Buyer: ${purchase.discordId}`,
            `Product: ${purchase.productName}`,
            `Reason: ${message}`,
        ].join('\n')
    )

    return {
        updated: true,
        status: 'manual_review',
    }
}

async function markDelivered(purchase, messageId = null) {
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
            _id: purchase._id,
            fulfillmentStatus: 'delivering',
        },
        update
    )

    return result.modifiedCount === 1
}

async function deliverQrisPurchase(client, purchaseId) {
    const purchase = await Purchase.findOneAndUpdate(
        {
            _id: purchaseId,
            paymentMethod: 'qris',
            paymentStatus: 'paid',
            fulfillmentStatus: 'delivering',
            deliveryClaimedAt: null,
        },
        {
            $set: {
                deliveryClaimedAt: new Date(),
            },
        },
        {
            new: true,
        }
    )

    if (!purchase) {
        return {
            skipped: true,
            reason: 'purchase_not_delivering',
        }
    }

    if (purchase.isScript) {
        try {
            if (
                !purchase.scriptChannelId ||
                !Array.isArray(purchase.buyerRoleIds) ||
                purchase.buyerRoleIds.length === 0
            ) {
                throw new Error(
                    'Script channel or buyer roles are missing'
                )
            }

            const channel = await client.channels.fetch(
                purchase.scriptChannelId
            )

            if (!channel?.guild) {
                throw new Error(
                    'Script channel or its guild could not be found'
                )
            }

            const member = await channel.guild.members.fetch(
                purchase.discordId
            )

            const rolesToAdd = purchase.buyerRoleIds.filter(
                roleId => !member.roles.cache.has(roleId)
            )

            if (rolesToAdd.length > 0) {
                await member.roles.add(rolesToAdd)
            }

            const recorded = await markDelivered(purchase)

            if (!recorded) {
                throw new Error(
                    'Roles granted, but delivery status could not be recorded'
                )
            }
            const latestPurchase = await Purchase.findById(
                purchase._id
            )

            await updateQrisDmStatus(
                client,
                latestPurchase || purchase,
                'success'
            )

            return {
                delivered: true,
                type: 'script',
                purchaseId: purchase._id,
            }
        } catch (error) {
            await markManualReview(
                { ...purchase.toObject(), client },
                error
            )

            console.error(
                '[QRIS SCRIPT DELIVERY]',
                purchase.transactionId,
                error
            )

            return {
                manualReview: true,
                reason: error.message,
            }
        }
    }

    try {
        if (
            !Array.isArray(purchase.stockItems) ||
            purchase.stockItems.length !== purchase.quantity ||
            purchase.stockItems.some(
                item => typeof item !== 'string' || !item.length
            )
        ) {
            throw new Error(
                'Allocated stock does not match purchase quantity'
            )
        }

        const buyer = await client.users.fetch(
            purchase.discordId
        )

        const safeProductId = String(
            purchase.productId
        ).replace(/[^a-zA-Z0-9_-]/g, '_')

        const buffer = Buffer.from(
            purchase.stockItems.join('\n'),
            'utf8'
        )

        const attachment = new AttachmentBuilder(buffer, {
            name: `${safeProductId}_${purchase.quantity}items.txt`,
        })

        const message = await buyer.send({
            content: [
                `${config.emoji.success} **Purchase Successful!**`,
                `${config.emoji.arrow} Product: **${purchase.productName}**`,
                `${config.emoji.arrow} Quantity: **${purchase.quantity}x**`,
                `${config.emoji.arrow} Total Paid: **Rp${purchase.totalPriceIDR.toLocaleString('id-ID')}**`,
                '',
                `${config.emoji.blue_crown} Your purchased items are attached below.`,
            ].join('\n'),
            files: [attachment],
        })

        const recorded = await markDelivered(
            purchase,
            message.id
        )

        if (!recorded) {
            throw new Error(
                'Items were sent, but delivery status could not be recorded'
            )
        }
        const latestPurchase = await Purchase.findById(
            purchase._id
        )

        await updateQrisDmStatus(
            client,
            latestPurchase || purchase,
            'success'
        )
        const backupAttachment = new AttachmentBuilder(
            buffer,
            {
                name: `${safeProductId}_${purchase.quantity}items.txt`,
            }
        )

        try {
            await sendBackupDM(
                client,
                [
                    `${config.emoji.success} **QRIS PURCHASE BACKUP**`,
                    `${config.emoji.success} Buyer: <@${purchase.discordId}>`,
                    `${config.emoji.success} Transaction: ${purchase.transactionId}`,
                    `${config.emoji.success} Product: ${purchase.productName}`,
                    `${config.emoji.success} Quantity: ${purchase.quantity}`,
                    `${config.emoji.success} Total: Rp${purchase.totalPriceIDR.toLocaleString('id-ID')}`,
                ].join('\n'),
                [backupAttachment]
            )
        } catch (backupError) {
            // Buyer delivery is already confirmed and persisted. A backup
            // notification failure must never turn a delivered order into
            // manual_review or trigger any retry of the buyer delivery.
            console.warn(
                '[QRIS DELIVERY] Backup notification failed:',
                purchase.transactionId,
                backupError.message
            )
        }

        return {
            delivered: true,
            type: 'stock',
            purchaseId: purchase._id,
            messageId: message.id,
        }

    } catch (error) {
        await markManualReview(
            { ...purchase.toObject(), client },
            error
        )

        console.error(
            '[QRIS STOCK DELIVERY]',
            purchase.transactionId,
            error
        )

        return {
            manualReview: true,
            reason: error.message,
        }
    }
}

module.exports = {
    deliverQrisPurchase,
}
