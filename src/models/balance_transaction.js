const mongoose = require('mongoose')

const balanceTransactionSchema = new mongoose.Schema({
    transactionId: {
        type: String,
        required: true,
        immutable: true,
    },

    discordId: {
        type: String,
        required: true,
        immutable: true,
    },

    type: {
        type: String,
        required: true,
        immutable: true,
    },

    amount: {
        type: Number,
        required: true,
        immutable: true,
    },

    description: {
        type: String,
        default: '',
        immutable: true,
    },

    productId: {
        type: String,
        default: null,
        immutable: true,
    },

    date: {
        type: Date,
        default: Date.now,
        immutable: true,
    },

    legacy: {
        type: Boolean,
        default: false,
        immutable: true,
    },

}, {
    versionKey: false,
    collection: 'balance_transactions',
})

balanceTransactionSchema.index(
    { transactionId: 1 },
    {
        unique: true,
        name: 'unique_balance_transaction_id',
    }
)

module.exports = mongoose.model(
    'BalanceTransaction',
    balanceTransactionSchema
)