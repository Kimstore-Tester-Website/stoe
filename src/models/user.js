const mongoose = require('mongoose')
const { formatCurrency } = require('../services/currency')

const userSchema = new mongoose.Schema({
    discordId: {
        type: String,
        required: true,
        unique: true,
    },

    discordTag: {
        type: String,
        required: true,
    },

    growId: {
        type: String,
        default: null,
    },  

    growIdNormalized: {
        type: String,
        default: null,
    },

    balance: {
        type: Number,
        default: 0,
    },

    transactions: [{
        type: {
            type: String,
        },
        amount: Number,
        description: String,
        transactionId: {
            type: String,
            default: null,
        },
        
        productId: String,
        date: {
            type: Date,
            default: Date.now,
        }
    }],

    totalSpent: {
        type: Number,
        default: 0,
    },

    createdAt: {
        type: Date,
        default: Date.now,
    }
})

userSchema.methods.getFormattedBalance = function () {
    return formatCurrency(this.balance)
}

module.exports = mongoose.model('User', userSchema)
