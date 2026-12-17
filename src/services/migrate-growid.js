
const User = require('../models/user')

async function migrateGrowIdNormalization() {
    const users = User.collection

    console.log('[MIGRATION] Checking existing GrowID duplicates...')

    const duplicates = await users.aggregate([
        {
            $match: {
                growId: { $type: 'string' }
            }
        },
        {
            $project: {
                discordId: 1,
                growId: 1,
                normalized: {
                    $toLower: {
                        $trim: { input: '$growId' }
                    }
                }
            }
        },
        {
            $match: {
                normalized: { $ne: '' }
            }
        },
        {
            $group: {
                _id: '$normalized',
                accounts: {
                    $push: {
                        discordId: '$discordId',
                        growId: '$growId'
                    }
                },
                count: { $sum: 1 }
            }
        },
        {
            $match: {
                count: { $gt: 1 }
            }
        }
    ]).toArray()

    if (duplicates.length > 0) {
        console.error('[MIGRATION] Duplicate GrowID detected:')
        console.error(JSON.stringify(duplicates, null, 2))

        throw new Error(
            'GrowID migration aborted: existing duplicate GrowIDs must be resolved first.'
        )
    }

    console.log('[MIGRATION] No duplicate GrowID found.')

    const result = await users.updateMany(
        {},
        [
            {
                $set: {
                    growIdNormalized: {
                        $cond: [
                            { $eq: [{ $type: '$growId' }, 'string'] },
                            {
                                $let: {
                                    vars: {
                                        normalized: {
                                            $toLower: {
                                                $trim: {
                                                    input: '$growId'
                                                }
                                            }
                                        }
                                    },
                                    in: {
                                        $cond: [
                                            { $eq: ['$$normalized', ''] },
                                            null,
                                            '$$normalized'
                                        ]
                                    }
                                }
                            },
                            null
                        ]
                    }
                }
            }
        ]
    )

    console.log(
        `[MIGRATION] Normalized ${result.modifiedCount} user document(s).`
    )

    await users.createIndex(
        { growIdNormalized: 1 },
        {
            unique: true,
            partialFilterExpression: {
                growIdNormalized: { $type: 'string' }
            },
            name: 'uniq_user_growid_normalized'
        }
    )

    console.log('[MIGRATION] Unique GrowID index ready.')
}

module.exports = migrateGrowIdNormalization
