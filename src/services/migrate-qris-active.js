
const Purchase = require('../models/purchase')

async function migrateQrisActive() {
    const duplicates = await Purchase.collection.aggregate([
        {
            $match: {
                paymentMethod: 'qris',
                paymentStatus: 'pending',
            },
        },
        {
            $group: {
                _id: '$discordId',
                count: { $sum: 1 },
                transactions: { $push: '$transactionId' },
            },
        },
        {
            $match: {
                count: { $gt: 1 },
            },
        },
    ]).toArray()

    if (duplicates.length > 0) {
        const details = duplicates.map(item =>
            `${item._id}: ${item.transactions.join(', ')}`
        )

        throw new Error(
            [
                'Duplicate pending QRIS purchases detected.',
                'Resolve these records manually before starting the bot:',
                ...details,
            ].join('\n')
        )
    }

    const result = await Purchase.collection.updateMany(
        {
            paymentMethod: 'qris',
            paymentStatus: 'pending',
            qrisActive: { $ne: true },
        },
        {
            $set: {
                qrisActive: true,
            },
        }
    )

    console.log(
        `[DB] QRIS active migration ready. Updated: ${result.modifiedCount}`
    )
}

module.exports = migrateQrisActive
