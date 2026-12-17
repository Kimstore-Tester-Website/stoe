
const { AttachmentBuilder } = require('discord.js')
const User = require('../models/user')
const Purchase = require('../models/purchase')
const settings = require('./settings')
const { idrToWL, formatIDR } = require('./currency')
const fintar = require('./fintar')
const config = require('../config')
const {
    reconcileExpiredQrisPurchase,
} = require('./fintar_webhook')
const {
    updateQrisDmStatus,
} = require('./qris_dm_status')

async function createQrisPurchase(
    interaction,
    product,
    quantity,
    transactionId
) {
    if (
        !config.fintarApiKey.startsWith('ft_live_') ||
        !config.fintarWebhookSecret
    ) {
        return { error: 'qris_not_configured' }
    }

    if (!/^\d{17,20}$/.test(String(transactionId))) {
        return { error: 'invalid_transaction' }
    }

    if (!Number.isSafeInteger(quantity) || quantity < 1) {
        return { error: 'invalid_quantity' }
    }

    if (
        !Number.isSafeInteger(product.priceIDR) ||
        product.priceIDR <= 0
    ) {
        return { error: 'invalid_price' }
    }

    const totalPriceIDR = product.priceIDR * quantity
    const buyRateDL = settings.getSync('gtid_buy_rate_dl', 0)
    const unitPriceWL = idrToWL(product.priceIDR, buyRateDL)

    if (
        !Number.isSafeInteger(totalPriceIDR) ||
        totalPriceIDR <= 0 ||
        !Number.isSafeInteger(unitPriceWL) ||
        unitPriceWL <= 0 ||
        !Number.isSafeInteger(unitPriceWL * quantity)
    ) {
        return { error: 'invalid_price' }
    }

    const user = await User.findOne({
        discordId: interaction.user.id,
    })

    if (!user?.growId) {
        return { error: 'no_growid' }
    }

    const externalId = `KS-${transactionId}`
    const idempotencyKey = `kimstore-qris-${transactionId}`

    const existing = await Purchase.findOne({ transactionId })

    if (existing && (
        existing.discordId !== interaction.user.id ||
        existing.paymentMethod !== 'qris' ||
        existing.productId !== product.productId ||
        existing.quantity !== quantity
    )) {
        return { error: 'duplicate' }
    }
    
    let purchase = existing

    if (!purchase) {
        const activePurchase = await Purchase.findOne({
            discordId: interaction.user.id,
            qrisActive: true,
        })

        if (activePurchase) {
            if (!activePurchase.fintarTransactionId) {
                if (
                    activePurchase.paymentStatus !== 'pending' ||
                    !activePurchase.fintarIdempotencyKey ||
                    !activePurchase.fintarRequestBody
                ) {
                    return { error: 'active_payment_exists' }
                }

                purchase = activePurchase

            } else {
                const expiresAt = activePurchase.fintarExpiresAt

                if (
                    expiresAt &&
                    new Date(expiresAt).getTime() <= Date.now()
                ) {
                    try {
                        await reconcileExpiredQrisPurchase(
                            activePurchase,
                            interaction.client
                        )
                    } catch (error) {
                        console.error(
                            '[FINTAR] Active QRIS reconciliation failed:',
                            activePurchase.transactionId,
                            error.message
                        )

                        return { error: 'active_payment_exists' }
                    }

                    const latestActivePurchase = await Purchase.findOne({
                        discordId: interaction.user.id,
                        qrisActive: true,
                    })

                    if (latestActivePurchase) {
                        return { error: 'active_payment_exists' }
                    }
                } else {
                    return { error: 'active_payment_exists' }
                }
            }

        }
    }

    if (!purchase) {
        const payload = {
            order_items: [{
                name: product.name,
                price: product.priceIDR,
                quantity,
            }],
            description: `Kim Store purchase: ${product.name} x${quantity}`,
            external_id: externalId,
            payment_methods: ['qris'],
            expires_in_minutes: 5,
            customer: {
                name: interaction.user.username,
                email: `${String(user.growId).trim().toLowerCase()}@gmail.com`,
            },
        }

        const rawBody = JSON.stringify(payload)

        try {
            [purchase] = await Purchase.create([{
                transactionId: String(transactionId),
                discordId: interaction.user.id,
                growId: user.growId,
                productId: product.productId,
                productName: product.name,
                quantity,
                totalPrice: unitPriceWL * quantity,
                totalPriceIDR,
                isScript: Boolean(product.isScript),
                stockItems: [],
                buyerRoleIds: product.buyerRoleIds || [],
                scriptChannelId: product.scriptChannelId || null,
                paymentMethod: 'qris',
                paymentStatus: 'pending',
                qrisActive: true,
                fulfillmentStatus: 'pending',
                fintarExternalId: externalId,
                fintarIdempotencyKey: idempotencyKey,
                fintarRequestBody: rawBody,
            }])
        } catch (error) {
            if (error.code === 11000) {
                const duplicatePurchase = await Purchase.findOne({
                    transactionId: String(transactionId),
                })

                if (duplicatePurchase) {
                    if (
                        duplicatePurchase.discordId !== interaction.user.id ||
                        duplicatePurchase.paymentMethod !== 'qris' ||
                        duplicatePurchase.productId !== product.productId ||
                        duplicatePurchase.quantity !== quantity
                    ) {
                        return { error: 'duplicate' }
                    }

                    purchase = duplicatePurchase
                } else {
                    const activePurchase = await Purchase.exists({
                        discordId: interaction.user.id,
                        qrisActive: true,
                    })

                    if (activePurchase) {
                        return { error: 'active_payment_exists' }
                    }

                    return { error: 'duplicate' }
                }
            } else {
                throw error
            }
        }
    }

    if (purchase.paymentStatus === 'paid') {
        return { error: 'already_paid' }
    }

    if (purchase.paymentStatus !== 'pending') {
        return { error: 'payment_not_pending' }
    }

    let transaction

    if (
        purchase.fintarTransactionId &&
        purchase.fintarQrString
    ) {
        transaction = {
            id: purchase.fintarTransactionId,
            amount: purchase.totalPriceIDR,
            payment: {
                type: 'qr',
                qr_string: purchase.fintarQrString,
            },
            expires_at: purchase.fintarExpiresAt,
        }
    } else {
        try {
            transaction = await fintar.createTransaction({
                idempotencyKey: purchase.fintarIdempotencyKey,
                rawBody: purchase.fintarRequestBody,
            })
        } catch (error) {
            const permanentClientError =
                Number.isInteger(error.status) &&
                error.status >= 400 &&
                error.status < 500 &&
                ![408, 409, 425, 429].includes(error.status)

            await Purchase.updateOne(
                {
                    transactionId: purchase.transactionId,
                    paymentStatus: 'pending',
                },
                {
                    $set: {
                        ...(permanentClientError
                            ? {
                                paymentStatus: 'failed',
                                qrisActive: false,
                            }
                            : {}),
                        lastDeliveryError:
                            `Fintar create failed (${error.status || 'network'}): ${String(error.message).slice(0, 800)}`,
                    },
                }
            )

            console.error('[FINTAR] Create transaction failed:', error)

            return { error: 'fintar_create_failed' }
        }

        const validResponse =
            transaction &&
            typeof transaction.id === 'string' &&
            transaction.payment?.type === 'qr' &&
            typeof transaction.payment.qr_string === 'string' &&
            transaction.payment.qr_string.length > 0 &&
            transaction.livemode === true &&
            Number(transaction.amount) === purchase.totalPriceIDR &&
            transaction.expires_at

        if (!validResponse) {
            await Purchase.updateOne(
                {
                    transactionId: purchase.transactionId,
                    paymentStatus: 'pending',
                },
                {
                    $set: {
                        lastDeliveryError:
                            'Fintar response failed QRIS/live/amount validation. Do not create another payment request.',
                        ...(transaction?.id
                            ? { fintarTransactionId: transaction.id }
                            : {}),
                    },
                }
            )

            return { error: 'fintar_invalid_response' }
        }

        const saved = await Purchase.findOneAndUpdate(
            {
                transactionId: purchase.transactionId,
                paymentStatus: 'pending',
                $or: [
                    { fintarTransactionId: null },
                    { fintarTransactionId: { $exists: false } },
                    { fintarTransactionId: transaction.id },
                ],
            },
            {
                $set: {
                    fintarTransactionId: transaction.id,
                    fintarQrString: transaction.payment.qr_string,
                    fintarExpiresAt: new Date(transaction.expires_at),
                    lastDeliveryError: null,
                },
            },
            { new: true }
        )

        if (!saved) {
            return { error: 'purchase_state_changed' }
        }

        purchase = saved
    }

    const expiresAt = purchase.fintarExpiresAt

    if (!expiresAt || new Date(expiresAt).getTime() <= Date.now()) {
        return { error: 'qris_expired' }
    }

    const qrBuffer = await fintar.generateQrImage(
        purchase.fintarQrString
    )

    const attachment = new AttachmentBuilder(qrBuffer, {
        name: `kimstore-qris-${transactionId}.png`,
    })

    const expiryText = new Date(expiresAt).toLocaleString('id-ID', {
        timeZone: 'Asia/Jakarta',
        dateStyle: 'medium',
        timeStyle: 'short',
    })

    const dmLines = [
        `${config.emoji.verify} **Kim Store QRIS Payment**`,
        '',
        `${config.emoji.arrow} Product: **${purchase.productName}**`,
    ]

    if (!purchase.isScript) {
        dmLines.push(`${config.emoji.arrow} Quantity: **${purchase.quantity}**`)
    }

    dmLines.push(
        `${config.emoji.arrow} Amount: **${formatIDR(purchase.totalPriceIDR)}**`,
        `${config.emoji.arrow} Order ID: \`${purchase.transactionId}\``,
        `${config.emoji.arrow} Expires: **${expiryText} WIB**`,
        '',
        `${config.emoji.loading} Scan the QR image above to pay. Payment will be verified automatically.`
    )

    const dmContent = dmLines.join('\n')

    try {
        const dmMessage = await interaction.user.send({
            content: dmContent,
            files: [attachment],
        })

        await Purchase.updateOne(
            {
                _id: purchase._id,
            },
            {
                $set: {
                    qrisDmChannelId: dmMessage.channelId,
                    qrisDmMessageId: dmMessage.id,
                },
            }
        )

        // Check again in case payment or fulfillment completed
        // before the DM message IDs were saved.
        const latestPurchase = await Purchase.findById(
            purchase._id
        )

        if (latestPurchase) {
            if (
                latestPurchase.fulfillmentStatus === 'delivered'
            ) {
                await updateQrisDmStatus(
                    interaction.client,
                    latestPurchase,
                    'success'
                )
            } else if (
                latestPurchase.fulfillmentStatus === 'manual_review'
            ) {
                await updateQrisDmStatus(
                    interaction.client,
                    latestPurchase,
                    'manual_review'
                )
            } else if (
                latestPurchase.fulfillmentStatus === 'compensated'
            ) {
                await updateQrisDmStatus(
                    interaction.client,
                    latestPurchase,
                    'compensated'
                )
            } else if (
                ['expired', 'failed'].includes(
                    latestPurchase.paymentStatus
                )
            ) {
                await updateQrisDmStatus(
                    interaction.client,
                    latestPurchase,
                    'expired'
                )
            }
        }

        return {
            ok: true,
            dmSent: true,
            purchase: latestPurchase || purchase,
        }
    } catch (error) {
        console.warn(
            '[FINTAR] Buyer DM failed:',
            interaction.user.id,
            error.message
        )

        return {
            ok: true,
            dmSent: false,
            purchase,
            qrBuffer,
        }
    }
}

module.exports = {
    createQrisPurchase,
}
