
const crypto = require('crypto')
const { AttachmentBuilder } = require('discord.js')

const User = require('../models/user')
const ScriptAccess = require('../models/script_access')
const HwidChangePayment = require('../models/hwid_change_payment')

const config = require('../config')
const fintar = require('./fintar')
const settings = require('./settings')
const { formatIDR, formatProductPrice } = require('./currency')

const {
    HwidError,
    normalizeHwid,
    getScriptProduct,
    assertBuyerRole,
    calculateChangePrice,
    assertNoUnresolvedManualReview,
} = require('./hwid')

async function createHwidChangeQris(interaction, productId, newHwid, verifiedMember) {
    const discordId = interaction.user.id
    const transactionId = `HWID-${interaction.id}`

    if (
        !config.fintarApiKey ||
        !config.fintarApiKey.startsWith('ft_live_') ||
        !config.fintarWebhookSecret
    ) {
        return { error: 'qris_not_configured' }
    }

    const normalizedHwid = normalizeHwid(newHwid)
    const product = await getScriptProduct(productId)

    const member = verifiedMember || interaction.member

    assertBuyerRole(member, product)
    await assertNoUnresolvedManualReview(discordId, product.productId)

    const access = await ScriptAccess.findOne({
        discordId,
        productId: product.productId,
        hwidNormalized: { $type: 'string' },
    }).lean()

    if (!access) {
        return { error: 'hwid_not_registered' }
    }

    if (access.hwidNormalized === normalizedHwid) {
        return { error: 'same_hwid' }
    }

    const changePriceIDR = calculateChangePrice(
        access.originalPurchasePriceIDR
    )

    const activeRequestKey = `${discordId}:${product.productId}`

    let request = await HwidChangePayment.findOne({
        transactionId,
    })

    if (request) {
        if (
            request.discordId !== discordId ||
            request.productId !== product.productId ||
            request.paymentMethod !== 'qris' ||
            request.newHwidNormalized !== normalizedHwid
        ) {
            return { error: 'duplicate' }
        }
    } else {
        const existingActive = await HwidChangePayment.findOne({
            activeRequestKey,
        })

        if (existingActive) {
            const canResume =
                existingActive.discordId === discordId &&
                existingActive.productId === product.productId &&
                existingActive.paymentMethod === 'qris' &&
                existingActive.paymentStatus === 'pending' &&
                existingActive.applicationStatus === 'pending' &&
                existingActive.newHwidNormalized === normalizedHwid

            if (!canResume) {
                return { error: 'active_payment_exists' }
            }

            request = existingActive
        } else {
            const user = await User.findOne({ discordId }).lean()

            if (!user?.growId) {
                return { error: 'no_growid' }
            }

            const externalId = `KS-${transactionId}`
            const idempotencyKey = `kimstore-hwid-qris-${transactionId}`

            const payload = {
                order_items: [{
                    name: `HWID Change - ${product.name}`,
                    price: changePriceIDR,
                    quantity: 1,
                }],
                description: `Kim Store HWID Change: ${product.name}`,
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
                [request] = await HwidChangePayment.create([{
                    transactionId,
                    discordId,
                    productId: product.productId,
                    oldHwidNormalized: access.hwidNormalized,
                    newHwidNormalized: normalizedHwid,
                    originalPurchasePriceIDR:
                        access.originalPurchasePriceIDR,
                    taxRate: 0.3,
                    changePriceIDR,
                    paymentMethod: 'qris',
                    paymentStatus: 'pending',
                    applicationStatus: 'pending',
                    activeRequestKey,
                    fintarExternalId: externalId,
                    fintarIdempotencyKey: idempotencyKey,
                    fintarRequestBody: rawBody,
                }])
            } catch (error) {
                if (error.code === 11000) {
                    return { error: 'active_payment_exists' }
                }

                throw error
            }
        }
    }

    if (
        request.paymentStatus !== 'pending' ||
        request.applicationStatus !== 'pending'
    ) {
        return { error: 'payment_not_pending' }
    }

    let transaction

    if (request.fintarTransactionId && request.fintarQrString) {
        transaction = {
            id: request.fintarTransactionId,
            amount: request.fintarBuyerAmountIDR,
            fee: request.fintarFeeIDR,
            net: request.changePriceIDR,
            fee_bearer: 'customer',
            payment: {
                type: 'qr',
                qr_string: request.fintarQrString,
            },
            expires_at: request.fintarExpiresAt,
            livemode: true,
        }
    } else {
        try {
            transaction = await fintar.createTransaction({
                idempotencyKey: request.fintarIdempotencyKey,
                rawBody: request.fintarRequestBody,
            })
        } catch (error) {
            const permanentClientError =
                Number.isInteger(error.status) &&
                error.status >= 400 &&
                error.status < 500 &&
                ![408, 409, 425, 429].includes(error.status)

            if (permanentClientError) {
                await HwidChangePayment.updateOne(
                    {
                        _id: request._id,
                        paymentStatus: 'pending',
                        applicationStatus: 'pending',
                    },
                    {
                        $set: {
                            paymentStatus: 'failed',
                            applicationStatus: 'failed',
                            activeRequestKey: null,
                            lastError:
                                `Fintar create failed (${error.status}): ${String(error.message).slice(0, 800)}`,
                        },
                    }
                )
            } else {
                await HwidChangePayment.updateOne(
                    {
                        _id: request._id,
                        paymentStatus: 'pending',
                        applicationStatus: 'pending',
                    },
                    {
                        $set: {
                            lastError:
                                `Fintar create uncertain: ${String(error.message).slice(0, 800)}`,
                        },
                    }
                )
            }

            console.error('[HWID QRIS] Fintar create failed:', error)

            return { error: 'fintar_create_failed' }
        }

        const validResponse =
            transaction &&
            typeof transaction.id === 'string' &&
            transaction.id.length > 0 &&
            transaction.payment?.type === 'qr' &&
            typeof transaction.payment.qr_string === 'string' &&
            transaction.payment.qr_string.length > 0 &&
            transaction.livemode === true &&
            Number.isSafeInteger(Number(transaction.amount)) &&
            Number.isSafeInteger(Number(transaction.fee)) &&
            Number.isSafeInteger(Number(transaction.net)) &&
            Number(transaction.fee) >= 0 &&
            Number(transaction.net) === changePriceIDR &&
            Number(transaction.amount) ===
                Number(transaction.net) + Number(transaction.fee) &&
            transaction.fee_bearer === 'customer' &&
            transaction.expires_at &&
            Number.isFinite(new Date(transaction.expires_at).getTime())

        if (!validResponse) {
            const hasTransactionId =
                typeof transaction?.id === 'string' &&
                transaction.id.length > 0

            const providerExpiry = transaction?.expires_at &&
                Number.isFinite(new Date(transaction.expires_at).getTime())
                    ? new Date(transaction.expires_at)
                    : hasTransactionId
                        ? new Date(Date.now() + 3 * 60 * 1000)
                        : null

            await HwidChangePayment.updateOne(
                {
                    _id: request._id,
                    paymentStatus: 'pending',
                    applicationStatus: 'pending',
                },
                {
                    $set: {
                        applicationStatus: 'manual_review',
                        ...(hasTransactionId
                            ? { fintarTransactionId: transaction.id }
                            : {}),
                        ...(providerExpiry
                            ? { fintarExpiresAt: providerExpiry }
                            : {}),
                        ...(Number.isSafeInteger(Number(transaction?.amount))
                            ? { fintarBuyerAmountIDR: Number(transaction.amount) }
                            : {}),
                        ...(Number.isSafeInteger(Number(transaction?.fee))
                            ? { fintarFeeIDR: Number(transaction.fee) }
                            : {}),
                        lastError:
                            'Fintar response failed QRIS/live/customer-fee/amount validation. Owner review is required before another HWID payment can be created.',
                        updatedAt: new Date(),
                    },
                }
            )

            return { error: 'fintar_invalid_response' }
        }

        const saved = await HwidChangePayment.findOneAndUpdate(
            {
                _id: request._id,
                paymentStatus: 'pending',
                applicationStatus: 'pending',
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
                    lastError: null,
                    updatedAt: new Date(),
                },
            },
            { new: true }
        )

        if (!saved) {
            return { error: 'payment_state_changed' }
        }

        request = saved
    }

    if (
        !request.fintarExpiresAt ||
        new Date(request.fintarExpiresAt).getTime() <= Date.now()
    ) {
        return { error: 'qris_expired' }
    }

    const latestAccess = await ScriptAccess.findOne({
        _id: access._id,
        discordId,
        productId: product.productId,
        hwidNormalized: access.hwidNormalized,
    }).lean()

    if (!latestAccess) {
        return { error: 'hwid_state_changed' }
    }

    const qrBuffer = await fintar.generateQrImage(
        request.fintarQrString
    )

    const attachment = new AttachmentBuilder(qrBuffer, {
        name: `kimstore-hwid-${interaction.id}.png`,
    })

    const expiryText = new Date(
        request.fintarExpiresAt
    ).toLocaleString('id-ID', {
        timeZone: 'Asia/Jakarta',
        dateStyle: 'medium',
        timeStyle: 'short',
    })

    const dmContent = [
        `${config.emoji.verify} **Kim Store HWID Change Payment**`,
        '',
        `${config.emoji.arrow} Product HWID: **${product.name}**`,
        `${config.emoji.arrow} Original script price: **${formatProductPrice(request.originalPurchasePriceIDR, settings.getSync('gtid_buy_rate_dl', 0))}**`,
        `${config.emoji.arrow} Change tax: **30%**`,
        `${config.emoji.arrow} Change price: **${formatProductPrice(request.changePriceIDR, settings.getSync('gtid_buy_rate_dl', 0))}**`,
        `${config.emoji.arrow} QRIS fee: **${formatIDR(request.fintarFeeIDR || 0)}**`,
        `${config.emoji.arrow} Total to pay: **${formatIDR(request.fintarBuyerAmountIDR)}**`,
        `${config.emoji.arrow} Order ID: \`${request.transactionId}\``,
        `${config.emoji.arrow} Expires: **${expiryText} WIB**`,
        '',
        `${config.emoji.loading} Scan the QR image above to confirm your HWID Change.`,
    ].join('\n')

    if (request.qrisDmMessageId) {
        return {
            ok: true,
            dmSent: true,
            request,
        }
    }

    const attemptId = crypto.randomUUID()
    const staleBefore = new Date(Date.now() - 10 * 60 * 1000)

    const claimed = await HwidChangePayment.findOneAndUpdate(
        {
            _id: request._id,
            paymentStatus: 'pending',
            applicationStatus: 'pending',
            qrisDmMessageId: null,
            $or: [
                { qrisDmAttemptId: null },
                { qrisDmAttemptId: { $exists: false } },
                { qrisDmClaimedAt: { $lte: staleBefore } },
            ],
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

    if (!claimed) {
        const latest = await HwidChangePayment.findById(request._id)

        return {
            ok: true,
            dmSent: Boolean(latest?.qrisDmMessageId),
            dmTrackingFailed: !latest?.qrisDmMessageId,
            request: latest || request,
        }
    }

    try {
        const beforeSend = await HwidChangePayment.exists({
            _id: request._id,
            paymentStatus: 'pending',
            qrisDmAttemptId: attemptId,
        })

        if (!beforeSend) {
            return { error: 'payment_state_changed' }
        }

        const message = await interaction.user.send({
            content: dmContent,
            files: [attachment],
        })

        const saved = await HwidChangePayment.updateOne(
            {
                _id: request._id,
                qrisDmAttemptId: attemptId,
                qrisDmMessageId: null,
            },
            {
                $set: {
                    qrisDmChannelId: message.channelId,
                    qrisDmMessageId: message.id,
                    qrisDmAttemptId: null,
                    qrisDmLastError: null,
                    qrisDmLastStatus: 'pending',
                },
            }
        )

        if (saved.matchedCount !== 1) {
            throw new Error(
                'HWID QRIS DM claim was lost before message tracking was saved'
            )
        }

        return {
            ok: true,
            dmSent: true,
            request: await HwidChangePayment.findById(request._id),
        }
    } catch (error) {
        await HwidChangePayment.updateOne(
            {
                _id: request._id,
                qrisDmAttemptId: attemptId,
            },
            {
                $set: {
                    qrisDmLastError: String(error.message).slice(0, 800),
                },
            }
        ).catch(() => {})

        console.error(
            '[HWID QRIS] Buyer DM failed:',
            discordId,
            error
        )

        return {
            ok: true,
            dmSent: false,
            dmTrackingFailed: true,
            request,
        }
    }
}

module.exports = {
    createHwidChangeQris,
}
