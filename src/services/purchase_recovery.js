const mongoose = require('mongoose')
const Purchase = require('../models/purchase')
const User = require('../models/user')
const BalanceTransaction = require('../models/balance_transaction')

const MANUAL_REVIEW = 'manual_review'

function cleanNote(note, max = 500) {
    return String(note == null ? '' : note).trim().slice(0, max)
}

function reviewEntry(action, byDiscordId, note = '') {
    return {
        action,
        byDiscordId: String(byDiscordId || ''),
        note: cleanNote(note),
        at: new Date(),
    }
}

async function listManualReview(limit = 25) {
    const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 25)

    return Purchase.find({ fulfillmentStatus: MANUAL_REVIEW })
        .sort({ createdAt: -1 })
        .limit(safeLimit)
}

async function getPurchase(transactionId) {
    return Purchase.findOne({
        transactionId: String(transactionId == null ? '' : transactionId),
    })
}

async function addReviewNote(transactionId, byDiscordId, note) {
    const trimmed = cleanNote(note)

    if (!trimmed) return { error: 'empty_note' }

    const updated = await Purchase.findOneAndUpdate(
        {
            transactionId: String(transactionId == null ? '' : transactionId),
        },
        {
            $push: {
                reviewLog: reviewEntry('note', byDiscordId, trimmed),
            },
        },
        { new: true }
    )

    if (!updated) return { error: 'not_found' }

    return { purchase: updated }
}

async function resolveDelivered(transactionId, byDiscordId, note) {
    const trimmed = cleanNote(note)

    if (!trimmed) return { error: 'empty_note' }

    const claimed = await Purchase.findOneAndUpdate(
        {
            transactionId: String(transactionId == null ? '' : transactionId),
            fulfillmentStatus: MANUAL_REVIEW,
        },
        {
            $set: {
                fulfillmentStatus: 'delivered',
                deliveredAt: new Date(),
                lastDeliveryError: null,
            },
            $push: {
                reviewLog: reviewEntry('mark_delivered', byDiscordId, trimmed),
            },
        },
        { new: true }
    )

    if (!claimed) return { error: 'not_resolvable' }

    return { purchase: claimed }
}

module.exports = {
    listManualReview,
    getPurchase,
    addReviewNote,
    resolveDelivered,
}