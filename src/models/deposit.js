const mongoose = require('mongoose')

const depositSchema = new mongoose.Schema({
    transactionId: {
        type: String,
        default: undefined,
    },

    growId: {
        type: String,
        required: true,
    },

    discordId: {
        type: String,
        default: null,
    },

    amountOriginal: {
        type: Number,
        required: true,
    },

    currency: {
        type: String,
        required: true,
    },

    amountWL: {
        type: Number,
        required: true,
    },

    source: {
        type: String,
        default: 'depo_lua',
    },

    status: {
        type: String,
        enum: ['pending', 'credited', 'rejected'],
        default: 'pending',
    },

    statusReason: {
        type: String,
        default: null,
    },

}, {
    timestamps: true,
    versionKey: false,
    collection: 'deposits',
})

depositSchema.index(
    { transactionId: 1 },
    {
        unique: true,
        sparse: true,
        name: 'uniq_deposit_transaction_id'
    }
)

module.exports = mongoose.model('Deposit', depositSchema)
