
const { AttachmentBuilder } = require('discord.js')
const User = require('../models/user')
const Purchase = require('../models/purchase')
const settings = require('./settings')
const { idrToWL, formatIDR, formatCurrency } = require('./currency')
const fintar = require('./fintar')
const config = require('../config')

function buildInstructions(instructions) {
    if (!instructions || !Array.isArray(instructions.steps)) return ''

    const lines = []

    if (instructions.title) {
        lines.push(`**${instructions.title}**`)
    }

    for (const [index, step] of instructions.steps.entries()) {
        lines.push(`${index + 1}. ${step}`)
    }

    return lines.join('\n')
}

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
            // If the previous create request timed out before its response
            // was saved, resume the exact same request using its persisted
            // idempotency key and byte-identical body. Never create a new key.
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
                // An existing provider transaction keeps the user's QRIS slot
                // locked until its paid webhook is processed or an Owner
                // performs an explicit, verified reconciliation.
                return { error: 'active_payment_exists' }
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
            instructions: purchase.paymentInstructions,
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
                    paymentInstructions: {
                        title: transaction.instructions?.title || null,
                        steps: Array.isArray(transaction.instructions?.steps)
                            ? transaction.instructions.steps.map(String)
                            : [],
                    },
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

    const dmContent = [
        '**Kim Store | QRIS Payment**',
        '',
        `Product: **${purchase.productName}**`,
        `Quantity: **${purchase.quantity}**`,
        `GrowID: **${purchase.growId}**`,
        `Amount: **${formatIDR(purchase.totalPriceIDR)}**`,
        `WL equivalent: **${formatCurrency(purchase.totalPrice)}**`,
        `Order ID: \`${purchase.transactionId}\``,
        `Expires: **${expiryText} WIB**`,
        '',
        buildInstructions(purchase.paymentInstructions),
        '',
        'Scan the QR image above to pay. Payment will be verified automatically. Do not send payment proof as a substitute for system confirmation.',
    ].filter(Boolean).join('\n')

    try {
        await interaction.user.send({
            content: dmContent,
            files: [attachment],
        })

        return {
            ok: true,
            dmSent: true,
            purchase,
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
