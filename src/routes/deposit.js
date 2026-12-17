const express = require('express')
const crypto = require('crypto')
const mongoose = require('mongoose')
const router = express.Router()

const User = require('../models/user')
const Deposit = require('../models/deposit')
const config = require('../config')
const { makeRateLimiter } = require('./rate-limit')
const { logDeposit } = require('../services/logs')
const { maskName } = require('../services/owner_ui')
const BalanceTransaction = require('../models/balance_transaction')

const limited = makeRateLimiter({ max: 10, windowMs: 60 * 1000 })

function secretMatches(candidate, expected) {
    const ha = crypto.createHash('sha256').update(String(candidate == null ? '' : candidate)).digest()
    const hb = crypto.createHash('sha256').update(String(expected == null ? '' : expected)).digest()
    return crypto.timingSafeEqual(ha, hb)
}

function toWL(amountNum, currencyUpper) {
    let multiplier

    if (currencyUpper === 'WL') multiplier = 1
    else if (currencyUpper === 'DL') multiplier = 100
    else if (currencyUpper === 'BGL') multiplier = 10000
    else return null

    const amountWL = amountNum * multiplier

    if (!Number.isSafeInteger(amountWL) || amountWL <= 0) {
        return null
    }

    return amountWL
}

function depositAlreadyProcessed(res, normalizedGrowId, amountNum, currencyUpper, amountWL) {
    return res.status(200).json({
        success: true,
        duplicate: true,
        dedupe: 'active',
        growid: normalizedGrowId,
        deposited: `${amountNum} ${currencyUpper}`,
        amountWL,
    })
}

function depositRejected(res) {
    return res.status(409).json({
        error: 'Deposit could not be applied. Please contact the owner for review.'
    })
}

async function finishDeposit(res, client, guild, updated, normalizedGrowId, amountNum, currencyUpper, amountWL, dedupe) {
    console.log(
        `[DEPOSIT] ${normalizedGrowId} deposited ${amountNum} ${currencyUpper} = ${amountWL} WL -> balance: ${updated.balance} WL`
    )

    if (guild) {
        const buyerName = String(updated.discordTag || 'Buyer').split('#')[0]

        await logDeposit(guild, [
            `${config.emoji.success} Balance added: **${amountWL} ${config.emoji.wl}** to Buyer: **${maskName(buyerName)}**`,
            `${config.emoji.arrow} Remaining Balance: **${updated.getFormattedBalance()}**`,
        ].join('\n'))
    }

    try {
        const discordUser = await client.users.fetch(updated.discordId)

        await discordUser.send({
            content: [
                `${config.emoji.success} **Deposit Received!**`,
                `${config.emoji.arrow} GrowID: **${normalizedGrowId}**`,
                `${config.emoji.arrow} Deposited: **${amountWL} ${config.emoji.wl}**`,
                `${config.emoji.arrow} Remaining Balance: **${updated.getFormattedBalance()}**`,
            ].join('\n')
        })
    } catch (e) {
        console.log(`[DEPOSIT] Could not DM user ${updated.discordId}`)
    }

    return res.status(200).json({
        success: true,
        dedupe,
        growid: normalizedGrowId,
        deposited: `${amountNum} ${currencyUpper}`,
        amountWL,
        newBalance: updated.balance,
    })
}

router.post('/deposit', limited, async (req, res) => {
    const { secret, growid, amount, currency } = req.body || {}

    if (!secretMatches(secret, config.depositSecret)) {
        console.log(`[DEPOSIT] Invalid secret key attempt ip=${req.ip}`)
        return res.status(401).json({ error: 'Unauthorized' })
    }

    if (
        typeof growid !== 'string' ||
        !growid.trim() ||
        growid.trim().length > 32 ||
        amount === undefined ||
        amount === null ||
        !currency
    ) {
        return res.status(400).json({
            error: 'Missing required fields: growid, amount, currency'
        })
    }

    const normalizedGrowId = growid.trim()
    const growIdKey = normalizedGrowId.toLowerCase()

    let amountNum

    if (typeof amount === 'number') {
        amountNum = amount
    } else if (
        typeof amount === 'string' &&
        /^\d+$/.test(amount.trim())
    ) {
        amountNum = Number(amount.trim())
    } else {
        return res.status(400).json({ error: 'Invalid amount' })
    }

    if (!Number.isSafeInteger(amountNum) || amountNum <= 0) {
        return res.status(400).json({ error: 'Invalid amount' })
    }

    const currencyUpper = String(currency).trim().toUpperCase()
    const amountWL = toWL(amountNum, currencyUpper)

    if (amountWL === null) {
        return res.status(400).json({
            error: 'Invalid amount or currency. Use positive safe integers with WL, DL, or BGL.'
        })
    }

    const rawTransactionId = req.body?.transactionId

    if (
        typeof rawTransactionId !== 'string' ||
        !rawTransactionId.trim()
    ) {
        return res.status(400).json({
            error: 'transactionId is required. Deposit cannot be credited without a unique transaction ID.'
        })
    }

    const depositTxId = rawTransactionId.trim()

    if (!/^[A-Za-z0-9_:\-.]{1,64}$/.test(depositTxId)) {
        return res.status(400).json({
            error: 'Invalid transactionId. Use 1-64 characters: letters, numbers, dash, underscore, colon, dot.'
        })
    }

    const client = req.app.get('discordClient')
    const guild = client?.guilds?.cache?.first()

    const user = await User.findOne({
        growIdNormalized: growIdKey
    })

    if (!user) {
        console.log(`[DEPOSIT] GrowID not found: ${normalizedGrowId}`)

        if (guild) {
            await logDeposit(guild, [
                `${config.emoji.error} **Deposit Failed, GrowID Not Registered**`,
                `${config.emoji.warning} Contact owner to Manual review required`,
            ].join('\n'))
        }

        return res.status(404).json({
            error: 'GrowID not registered. User must set GrowID first.'
        })
    }

    const session = await mongoose.startSession()
    let outcome

    try {
        await session.withTransaction(async () => {
        outcome = undefined

        const existingBalanceTransaction =
            await BalanceTransaction.findOne({
                transactionId: depositTxId,
            }).session(session)

        if (existingBalanceTransaction) {
            throw Object.assign(
                new Error('DEPOSIT_TRANSACTION_ID_ALREADY_USED'),
                { depositRejected: true }
            )
        }

        await Deposit.create([{
            transactionId: depositTxId,
            growId: user.growId,
            discordId: user.discordId,
            amountOriginal: amountNum,
            currency: currencyUpper,
            amountWL,
            source: 'depo_lua',
            status: 'pending',
        }], { session })

        const credited = await User.findOneAndUpdate(
            {
                _id: user._id,
                growIdNormalized: growIdKey,
                balance: {
                    $lte: Number.MAX_SAFE_INTEGER - amountWL,
                },
                'transactions.transactionId': {
                    $ne: depositTxId,
                },
            },
            {
                $inc: {
                    balance: amountWL,
                },
            },
            {
                new: true,
                session,
            }
        )

        if (!credited) {
            throw Object.assign(
                new Error('DEPOSIT_REJECTED'),
                { depositRejected: true }
            )
        }

        await BalanceTransaction.create(
            [{
                transactionId: depositTxId,
                discordId: user.discordId,
                type: 'deposit',
                amount: amountWL,
                description: `Deposit ${amountNum} ${currencyUpper}`,
                date: new Date(),
                legacy: false,
            }],
            { session }
        )

        const ledgerUpdate = await Deposit.updateOne(
            {
                transactionId: depositTxId,
                status: 'pending',
            },
            {
                $set: {
                    status: 'credited',
                },
            },
            { session }
        )

        if (ledgerUpdate.modifiedCount !== 1) {
            throw new Error(
                'Deposit ledger status could not be committed'
            )
        }

        outcome = { user: credited }
        })

        if (!outcome?.user) {
            throw new Error(
                'Deposit transaction completed without a result'
            )
        }

    } catch (error) {
        if (error.code === 11000) {
            const existing = await Deposit.findOne({
                transactionId: depositTxId,
            }).lean()

            if (!existing) {
                const balanceTransaction =
                    await BalanceTransaction.findOne({
                        transactionId: depositTxId,
                    }).lean()

                if (balanceTransaction) {
                    console.warn(
                        `[DEPOSIT] Transaction ID already used by another balance transaction: ${depositTxId}`
                    )

                    return res.status(409).json({
                        error: 'Transaction ID has already been used. Please contact the owner.',
                    })
                }

                throw error
            }

            const sameDeposit =
                String(existing.growId).toLowerCase() === growIdKey &&
                existing.discordId === user.discordId &&
                existing.amountOriginal === amountNum &&
                existing.currency === currencyUpper &&
                existing.amountWL === amountWL &&
                existing.source === 'depo_lua'

            if (!sameDeposit) {
                console.warn(
                    `[DEPOSIT] Transaction ID collision with different payload: ${depositTxId}`
                )

                return res.status(409).json({
                    error: 'Transaction ID has already been used with different deposit data. Please contact the owner.',
                })
            }

            if (existing.status !== 'credited') {
                console.warn(
                    `[DEPOSIT] Existing transaction requires review: ${depositTxId}, status=${existing.status}`
                )

                return depositRejected(res)
            }

            console.log(
                `[DEPOSIT] Duplicate deposit ignored: ${depositTxId}`
            )

            return depositAlreadyProcessed(
                res,
                normalizedGrowId,
                amountNum,
                currencyUpper,
                amountWL
            )
        }

        if (error.depositRejected) {
            console.warn(
                `[DEPOSIT] Rejected: ${normalizedGrowId}, tx=${depositTxId}`
            )

            return depositRejected(res)
        }

        throw error

    } finally {
        await session.endSession()
    }

    return await finishDeposit(
        res,
        client,
        guild,
        outcome.user,
        normalizedGrowId,
        amountNum,
        currencyUpper,
        amountWL,
        'active'
    )
})

module.exports = router
