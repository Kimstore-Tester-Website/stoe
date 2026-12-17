
const User = require('../models/user')
const BalanceTransaction = require('../models/balance_transaction')

const BATCH_SIZE = 500

const MIGRATION_KEY = 'balance_transactions_legacy_v1'

const LEGACY_TESTING_EXEMPT_DISCORD_IDS = new Set([
    '1457088100466561070'
])

function isValidLegacyAmount(amount) {
    return (
        typeof amount === 'number' &&
        Number.isSafeInteger(amount) &&
        amount >= 0
    )
}

async function migrateBalanceTransactions() {
    const users = User.collection
    const ledger = BalanceTransaction.collection
    const migrations = User.db.collection('system_migrations')

    const completedMigration = await migrations.findOne({
        _id: MIGRATION_KEY
    })

    if (completedMigration) {
        console.log(
            '[LEDGER MIGRATION] Legacy migration already completed. Skipping.'
        )
        return
    }

    console.log('[LEDGER MIGRATION] Checking legacy transactions...')

    const duplicates = await users.aggregate([
        { $unwind: '$transactions' },
        {
            $match: {
                'transactions.transactionId': {
                    $type: 'string',
                    $ne: ''
                }
            }
        },
        {
            $group: {
                _id: '$transactions.transactionId',
                accounts: {
                    $push: {
                        discordId: '$discordId',
                        type: '$transactions.type',
                        amount: '$transactions.amount'
                    }
                },
                count: { $sum: 1 }
            }
        },
        { $match: { count: { $gt: 1 } } },
        { $limit: 20 }
    ]).toArray()

    if (duplicates.length > 0) {
        console.error(
            '[LEDGER MIGRATION] Duplicate transaction IDs detected:'
        )
        console.error(JSON.stringify(duplicates, null, 2))

        throw new Error(
            'Balance ledger migration aborted: duplicate legacy transaction IDs must be reviewed.'
        )
    }

    console.log('[LEDGER MIGRATION] No duplicate legacy IDs found.')

    const cursor = users.aggregate([
        { $match: { 'transactions.0': { $exists: true } } },
        {
            $project: {
                discordId: 1,
                transactions: 1
            }
        }
    ], {
        allowDiskUse: true
    })

    const invalidTransactions = []
    let exemptedInvalidCount = 0

    for await (const user of cursor) {
        if (!user.discordId || !Array.isArray(user.transactions)) {
            invalidTransactions.push({
                discordId: user.discordId || null,
                reason: 'Invalid user document or transactions array'
            })
            continue
        }

        for (let index = 0; index < user.transactions.length; index++) {
            const tx = user.transactions[index]

            if (!tx || typeof tx !== 'object') {
                invalidTransactions.push({
                    discordId: user.discordId,
                    index,
                    reason: 'Invalid transaction object'
                })
                continue
            }

            if (!isValidLegacyAmount(tx.amount)) {
                if (
                    LEGACY_TESTING_EXEMPT_DISCORD_IDS.has(
                        user.discordId
                    )
                ) {
                    exemptedInvalidCount++
                    continue
                }

                invalidTransactions.push({
                    discordId: user.discordId,
                    index,
                    type: tx.type,
                    transactionId: tx.transactionId,
                    amount: tx.amount,
                    amountType: typeof tx.amount,
                    reason: 'Invalid transaction amount'
                })
            }
        }
    }

    if (invalidTransactions.length > 0) {
        console.error(
            '[LEDGER MIGRATION] Invalid legacy transactions found:'
        )
        console.error(
            JSON.stringify(invalidTransactions.slice(0, 20), null, 2)
        )

        throw new Error(
            `Balance ledger migration aborted: ${invalidTransactions.length} invalid legacy transaction(s) found. No ledger records were written during this run.`
        )
    }

    console.log('[LEDGER MIGRATION] Legacy transaction validation passed.')

    await ledger.createIndex(
        { transactionId: 1 },
        {
            unique: true,
            name: 'uniq_balance_transaction_id'
        }
    )

    console.log('[LEDGER MIGRATION] Unique ledger index ready.')

    const migrationCursor = users.aggregate([
        { $match: { 'transactions.0': { $exists: true } } },
        {
            $project: {
                discordId: 1,
                transactions: 1
            }
        }
    ], {
        allowDiskUse: true
    })

    let operations = []
    let processed = 0
    let generatedLegacyIds = 0
    let skippedInvalidTesting = 0

    async function flushBatch() {
        if (operations.length === 0) return

        const batchSize = operations.length

        await ledger.bulkWrite(
            operations,
            { ordered: true }
        )

        processed += batchSize
        operations = []
    }

    for await (const user of migrationCursor) {
        for (let index = 0; index < user.transactions.length; index++) {
            const tx = user.transactions[index]

            if (!isValidLegacyAmount(tx.amount)) {
                if (
                    LEGACY_TESTING_EXEMPT_DISCORD_IDS.has(
                        user.discordId
                    )
                ) {
                    skippedInvalidTesting++
                    continue
                }

                throw new Error(
                    `Unexpected invalid transaction during migration: ${user.discordId}:${index}`
                )
            }

            const hasTransactionId =
                typeof tx.transactionId === 'string' &&
                tx.transactionId.trim().length > 0

            const transactionId = hasTransactionId
                ? tx.transactionId
                : `legacy:${user.discordId}:${index}`

            const type =
                typeof tx.type === 'string' && tx.type.trim()
                    ? tx.type
                    : 'legacy_unknown'

            const description =
                typeof tx.description === 'string'
                    ? tx.description
                    : ''

            const productId =
                typeof tx.productId === 'string'
                    ? tx.productId
                    : null

            const date =
                tx.date instanceof Date && !Number.isNaN(tx.date.getTime())
                    ? tx.date
                    : new Date()

            const document = {
                transactionId,
                discordId: user.discordId,
                type,
                amount: tx.amount,
                description,
                productId,
                date,
                legacy: true
            }

            operations.push({
                updateOne: {
                    filter: {
                        transactionId,
                        discordId: user.discordId,
                        type,
                        amount: tx.amount,
                        description,
                        productId
                    },
                    update: {
                        $setOnInsert: document
                    },
                    upsert: true
                }
            })

            if (!hasTransactionId) {
                generatedLegacyIds++
            }

            if (operations.length >= BATCH_SIZE) {
                await flushBatch()
            }
        }
    }

    await flushBatch()

    await migrations.insertOne({
        _id: MIGRATION_KEY,
        completedAt: new Date(),
        processedTransactions: processed,
        generatedLegacyIds,
        skippedInvalidTesting
    })

    console.log(
        `[LEDGER MIGRATION] Processed ${processed} legacy transaction(s).`
    )

    if (generatedLegacyIds > 0) {
        console.log(
            `[LEDGER MIGRATION] Generated ${generatedLegacyIds} IDs for legacy transactions without transactionId.`
        )
    }

    if (skippedInvalidTesting > 0) {
        console.warn(
            `[LEDGER MIGRATION] Excluded ${skippedInvalidTesting} invalid legacy testing transaction(s).`
        )
    }

    console.log('[LEDGER MIGRATION] Migration completed.')
}

module.exports = migrateBalanceTransactions
