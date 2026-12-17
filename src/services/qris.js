const crypto = require('crypto')
const mongoose = require('mongoose')

const Deposit = require('../models/deposit')
const User = require('../models/user')
const settings = require('./settings')
const { formatIDR } = require('./currency')

function activeRate() {
    const rate = settings.getSync('gtid_buy_rate', 0)

    return Number.isSafeInteger(rate) && rate > 0 ? rate : 0
}

function qrisImageUrl() {
    const url = settings.getSync('qris_image_url', '')

    return typeof url === 'string' && url.startsWith('https://') ? url : ''
}

function isConfigured() {
    return activeRate() > 0 && qrisImageUrl() !== ''
}

function minAmount() {
    const n = Number(settings.getSync('qris_min_idr', 10000))

    return Number.isSafeInteger(n) && n > 0 ? n : 10000
}

function parseAmount(raw) {
    const text = String(raw == null ? '' : raw).trim()

    if (!/^\d{1,7}$/.test(text)) {
        return null
    }

    const n = Number(text)

    return Number.isSafeInteger(n) && n > 0 ? n : null
}

async function newTransactionId() {
    for (let attempt = 0; attempt < 3; attempt++) {
        const candidate = `qris-${crypto.randomBytes(8).toString('hex')}`
        const existing = await Deposit.findOne({ transactionId: candidate })
            .select('_id')
            .lean()

        if (!existing) {
            return candidate
        }
    }

    throw new Error('QRIS request id collision after 3 attempts')
}

async function createRequest(user, rawAmount) {
    const amount = parseAmount(rawAmount)

    if (amount === null) {
        return { error: 'invalid_amount' }
    }

    if (!user.growId) {
        return { error: 'no_growid' }
    }

    if (!qrisImageUrl()) {
        return { error: 'qris_not_configured' }
    }

    const rate = activeRate()

    if (rate <= 0) {
        return { error: 'rate_off' }
    }

    const minimum = minAmount()

    if (amount < minimum) {
        return { error: 'too_small', minimum }
    }

    const creditWL = Math.floor(amount / rate)

    if (creditWL < 1) {
        return { error: 'too_small', minimum: rate }
    }

    const transactionId = await newTransactionId()

    const created = await Deposit.create([{
        transactionId,
        growId: user.growId,
        discordId: user.discordId,
        amountOriginal: amount,
        currency: 'IDR',
        amountWL: creditWL,
        source: 'qris',
        status: 'pending',
    }])

    return { request: created[0], creditWL }
}

async function listPending(limit = 25) {
    return Deposit.find({ source: 'qris', status: 'pending' })
        .sort({ createdAt: -1 })
        .limit(limit)
}

async function getQrisDeposit(depositId) {
    if (!/^[a-f0-9]{24}$/i.test(String(depositId))) {
        return null
    }

    return Deposit.findOne({ _id: depositId, source: 'qris' })
}

async function approve(depositId, ownerId, note) {
    const deposit = await getQrisDeposit(depositId)

    if (!deposit) {
        return { error: 'not_found' }
    }

    if (deposit.status !== 'pending') {
        return { error: 'already_processed', deposit }
    }

    const growIdRegex = {
        $regex: `^${deposit.growId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
        $options: 'i',
    }

    const user = await User.findOne({ $or: [{ discordId: deposit.discordId }, { growId: growIdRegex }] })

    if (!user) {
        return { error: 'user_not_found', deposit }
    }

    const cleanNote = String(note == null ? '' : note).trim().slice(0, 500)
    const session = await mongoose.startSession()
    let outcome

    try {
        await session.withTransaction(async () => {
            outcome = undefined

            const claim = await Deposit.updateOne(
                { _id: deposit._id, status: 'pending' },
                {
                    $set: {
                        status: 'credited',
                        statusReason: cleanNote || 'approved by owner',
                    },
                },
                { session }
            )

            if (claim.modifiedCount === 0) {
                outcome = { already: true }
                return
            }

            const credited = await User.findOneAndUpdate(
                {
                    _id: user._id,
                    balance: { $lte: Number.MAX_SAFE_INTEGER - deposit.amountWL },
                    'transactions.transactionId': { $ne: deposit.transactionId },
                },
                {
                    $inc: { balance: deposit.amountWL },
                    $push: {
                        transactions: {
                            type: 'deposit',
                            amount: deposit.amountWL,
                            description: `QRIS deposit ${formatIDR(deposit.amountOriginal)}`,
                            transactionId: deposit.transactionId,
                        },
                    },
                },
                { new: true, session }
            )

            if (!credited) {
                const fresh = await User.findOne({ _id: user._id })
                    .select('transactions.transactionId')
                    .session(session)

                if (fresh?.transactions.some(tx => tx.transactionId === deposit.transactionId)) {
                    outcome = { duplicate: true }
                } else {
                    outcome = { rejected: true }
                }

                throw Object.assign(new Error('QRIS_APPROVE_ABORT'), { qrisOutcome: outcome })
            }

            outcome = { deposit, user: credited }
            outcome.deposit.status = 'credited'
            outcome.deposit.statusReason = cleanNote || 'approved by owner'
        })

        if (outcome.already) {
            return { error: 'already_processed', deposit }
        }

        if (outcome.duplicate) {
            deposit.status = 'credited'
            deposit.statusReason = 'credited before (duplicate guard)'
            return { deposit, user, duplicate: true }
        }

        return outcome
    } catch (error) {
        if (error.qrisOutcome?.rejected) {
            return { error: 'rejected', deposit }
        }

        throw error
    } finally {
        await session.endSession()
    }
}

async function reject(depositId, ownerId, note) {
    const cleanNote = String(note == null ? '' : note).trim().slice(0, 500)

    if (!cleanNote) {
        return { error: 'empty_note' }
    }

    const deposit = await getQrisDeposit(depositId)

    if (!deposit) {
        return { error: 'not_found' }
    }

    if (deposit.status !== 'pending') {
        return { error: 'already_processed', deposit }
    }

    const claim = await Deposit.updateOne(
        { _id: deposit._id, status: 'pending' },
        { $set: { status: 'rejected', statusReason: cleanNote } }
    )

    if (claim.modifiedCount === 0) {
        return { error: 'already_processed', deposit }
    }

    deposit.status = 'rejected'
    deposit.statusReason = cleanNote

    return { deposit }
}

module.exports = {
    activeRate,
    qrisImageUrl,
    isConfigured,
    minAmount,
    parseAmount,
    createRequest,
    listPending,
    getQrisDeposit,
    approve,
    reject,
}
