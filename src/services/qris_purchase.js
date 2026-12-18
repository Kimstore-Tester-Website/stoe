const crypto = require('crypto')
const { AttachmentBuilder } = require('discord.js')
const User = require('../models/user')
const Purchase = require('../models/purchase')
const settings = require('./settings')
const { idrToWL, formatIDR, formatPriceWithWL } = require('./currency')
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
    if (!Number.isSafeInteger(totalPriceIDR) || totalPriceIDR < 1000) {
    return { error: 'qris_below_minimum' }
}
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
                return { error: 'active_payment_exists' }
            }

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
            fee_bearer: 'customer',
            expires_in_minutes: 3,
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
            amount: purchase.fintarBuyerAmountIDR ?? purchase.totalPriceIDR,
            fee: purchase.fintarFeeIDR ?? 0,
            net: purchase.totalPriceIDR,
            fee_bearer: purchase.fintarBuyerAmountIDR != null
                ? 'customer'
                : 'merchant',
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
            Number.isSafeInteger(Number(transaction.amount)) &&
            Number.isSafeInteger(Number(transaction.fee)) &&
            Number.isSafeInteger(Number(transaction.net)) &&
            Number(transaction.fee) >= 0 &&
            Number(transaction.net) === purchase.totalPriceIDR &&
            Number(transaction.amount) ===
                Number(transaction.net) + Number(transaction.fee) &&
            transaction.fee_bearer === 'customer' &&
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
                            'Fintar response failed QRIS/live/customer-fee/amount validation. Do not create another payment request.',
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
                    fintarBuyerAmountIDR: Number(transaction.amount),
                    fintarFeeIDR: Number(transaction.fee),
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

    if (purchase.fintarBuyerAmountIDR != null) {
        dmLines.push(
            `${config.emoji.arrow} Product price: **${formatPriceWithWL(purchase.totalPriceIDR, purchase.totalPrice)}**`,
            `${config.emoji.arrow} QRIS fee: **${formatIDR(purchase.fintarFeeIDR || 0)}**`,
            `${config.emoji.arrow} Total to pay: **${formatIDR(purchase.fintarBuyerAmountIDR)}**`
        )
    } else {
        dmLines.push(
            `${config.emoji.arrow} Amount: **${formatPriceWithWL(purchase.totalPriceIDR, purchase.totalPrice)}**`
        )
    }

    dmLines.push(
        `${config.emoji.arrow} Order ID: \`${purchase.transactionId}\``,
        `${config.emoji.arrow} Expires: **${expiryText} WIB**`,
        '',
        `${config.emoji.loading} Scan the QR image above to pay. Payment will be verified automatically.`
    )

    const dmContent = dmLines.join('\n')

    const syncExistingDm = async latestPurchase => {
        let status = null

        if (latestPurchase.fulfillmentStatus === 'delivered') {
            status = 'success'
        } else if (latestPurchase.fulfillmentStatus === 'manual_review') {
            status = 'manual_review'
        } else if (latestPurchase.fulfillmentStatus === 'compensated') {
            status = 'compensated'
        } else if (
            ['expired', 'failed'].includes(latestPurchase.paymentStatus)
        ) {
            status = latestPurchase.paymentStatus
        } else if (latestPurchase.paymentStatus === 'paid') {
            status = 'processing'
        }

        if (status) {
            await updateQrisDmStatus(
                interaction.client,
                latestPurchase,
                status
            )
        }
    }

    const latestBeforeDm = await Purchase.findById(purchase._id)

    if (!latestBeforeDm) {
        return { error: 'purchase_state_changed' }
    }

    if (latestBeforeDm.qrisDmMessageId) {
        await syncExistingDm(latestBeforeDm)

        return {
            ok: true,
            dmSent: true,
            purchase: latestBeforeDm,
        }
    }

    if (
        latestBeforeDm.qrisDmClaimedAt ||
        latestBeforeDm.qrisDmAttemptId
    ) {
        return {
            ok: true,
            dmSent: false,
            dmTrackingFailed: true,
            purchase: latestBeforeDm,
        }
    }

    const attemptId = crypto.randomUUID()

    const claimedPurchase = await Purchase.findOneAndUpdate(
        {
            _id: purchase._id,
            paymentMethod: 'qris',
            paymentStatus: 'pending',
            qrisDmMessageId: null,
            qrisDmClaimedAt: null,
            qrisDmAttemptId: null,
        },
        {
            $set: {
                qrisDmClaimedAt: new Date(),
                qrisDmAttemptId: attemptId,
                qrisDmLastError: null,
            },
        },
        { new: true }
    )

    if (!claimedPurchase) {
        const latest = await Purchase.findById(purchase._id)

        if (!latest) {
            return { error: 'purchase_state_changed' }
        }

        if (latest.qrisDmMessageId) {
            await syncExistingDm(latest)

            return {
                ok: true,
                dmSent: true,
                purchase: latest,
            }
        }

        if (latest.paymentStatus !== 'pending') {
            return {
                error: latest.paymentStatus === 'paid'
                    ? 'already_paid'
                    : 'payment_not_pending',
            }
        }

        return {
            ok: true,
            dmSent: false,
            dmTrackingFailed: true,
            purchase: latest,
        }
    }

    const beforeSend = await Purchase.findOne({
        _id: purchase._id,
        paymentMethod: 'qris',
        paymentStatus: 'pending',
        qrisDmAttemptId: attemptId,
    })

    if (!beforeSend) {
        await Purchase.updateOne(
            { _id: purchase._id, qrisDmAttemptId: attemptId },
            {
                $set: {
                    qrisDmAttemptId: null,
                    qrisDmClaimedAt: null,
                },
            }
        )

        const latest = await Purchase.findById(purchase._id)

        return {
            error: latest?.paymentStatus === 'paid'
                ? 'already_paid'
                : 'payment_not_pending',
        }
    }

    let dmMessage

    try {
        dmMessage = await interaction.user.send({
            content: dmContent,
            files: [attachment],
        })
    } catch (error) {
        await Purchase.updateOne(
            {
                _id: purchase._id,
                qrisDmAttemptId: attemptId,
            },
            {
                $set: {
                    qrisDmLastError: String(error.message).slice(0, 800),
                },
            }
        ).catch(saveError => {
            console.error(
                '[FINTAR] Failed to record QRIS DM error:',
                purchase.transactionId,
                saveError
            )
        })

        console.warn(
            '[FINTAR] Buyer DM failed:',
            interaction.user.id,
            error.message
        )

        return {
            ok: true,
            dmSent: false,
            dmTrackingFailed: true,
            purchase: claimedPurchase,
        }
    }

    try {
        const saved = await Purchase.updateOne(
            {
                _id: purchase._id,
                qrisDmAttemptId: attemptId,
                qrisDmMessageId: null,
            },
            {
                $set: {
                    qrisDmChannelId: dmMessage.channelId,
                    qrisDmMessageId: dmMessage.id,
                    qrisDmAttemptId: null,
                    qrisDmLastError: null,
                },
            }
        )

        if (saved.matchedCount !== 1) {
            throw new Error(
                'QRIS DM claim was lost before message tracking was saved'
            )
        }
    } catch (error) {
        console.error(
            '[FINTAR] QRIS DM was sent but message IDs could not be saved:',
            purchase.transactionId,
            dmMessage.id,
            error
        )

        return {
            ok: true,
            dmSent: true,
            dmTrackingFailed: true,
            purchase: claimedPurchase,
        }
    }

    let latestPurchase = purchase

    try {
        latestPurchase = await Purchase.findById(purchase._id) || purchase

        if (latestPurchase.qrisDmMessageId === dmMessage.id) {
            await syncExistingDm(latestPurchase)
        }
    } catch (error) {
        console.error(
            '[FINTAR] Failed to synchronize QRIS DM status:',
            purchase.transactionId,
            error
        )
    }

    return {
        ok: true,
        dmSent: true,
        purchase: latestPurchase,
    }
}

module.exports = {
    createQrisPurchase,
}