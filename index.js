
const mongoose = require('mongoose')

const config = require('./src/config')
const { createClient } = require('./src/bot/client')
const { registerEvents } = require('./src/bot/register-events')
const { createServer } = require('./src/api/server')
const Purchase = require('./src/models/purchase')
const LicenseTransferPayment = require('./src/models/license_transfer_payment')
const Deposit = require('./src/models/deposit')
const settings = require('./src/services/settings')
const autoRate = require('./src/services/auto_rate')
const migrateGrowIdNormalization = require('./src/services/migrate-growid')
const migrateBalanceTransactions = require('./src/services/migrate-balance-transactions')
const migrateProductPrices = require('./src/services/migrate-product-prices')
const FintarEvent = require('./src/models/fintar_event')
const migrateQrisActive = require('./src/services/migrate-qris-active')
const initializeLicenseDatabase = require('./src/services/license_database')

const {
    reconcileExpiredQrisPurchases,
} = require('./src/services/fintar_webhook')

const {
    reconcileExpiredLicenseTransferQrisPayments,
    reconcileLicenseQrisDmStatuses,
} = require('./src/services/license_transfer_qris_reconciliation')

const {
    updateQrisDmStatus,
} = require('./src/services/qris_dm_status')
const { updateLicenseTransferQrisDmStatus } = require('./src/services/license_transfer_qris_dm_status')

const client = createClient()
registerEvents(client)

const app = createServer(client)
const PORT = config.depositPort || 3000

let server
let qrisReconciliationRunning = false

async function runQrisReconciliation(source) {
    if (qrisReconciliationRunning) {
        return
    }

    qrisReconciliationRunning = true

    try {
        await reconcileExpiredQrisPurchases(client)
    } catch (error) {
        console.error(
            `[QRIS RECOVERY] ${source} purchase reconciliation failed:`,
            error
        )
    }

    try {
        await reconcileExpiredLicenseTransferQrisPayments(client)
    } catch (error) {
        console.error(
            `[LICENSE QRIS RECOVERY] ${source} reconciliation failed:`,
            error
        )
    }

    try {
        await reconcileLicenseQrisDmStatuses(client)
    } catch (error) {
        console.error(
            `[LICENSE QRIS DM RECOVERY] ${source} status recovery failed:`,
            error
        )
    } finally {
        qrisReconciliationRunning = false
    }
}

async function start() {
    await mongoose.connect(config.mongoUri)
    console.log('[DB] Connected to MongoDB')

    const mongoHello = await mongoose.connection.db.admin().command({
        hello: 1,
    })

    if (!mongoHello.setName && mongoHello.msg !== 'isdbgrid') {
        throw new Error(
            'MongoDB replica set or sharded cluster is required. QRIS atomic fulfillment uses MongoDB transactions.'
        )
    }

    console.log('[DB] Transaction-capable MongoDB topology confirmed')

    await initializeLicenseDatabase()

    await migrateGrowIdNormalization()
    console.log('[DB] GrowID normalization ready')

    await migrateProductPrices()
    console.log('[DB] Product IDR price migration ready')

    await migrateBalanceTransactions()
    console.log('[DB] Balance transaction ledger ready')

    await migrateQrisActive()

    await Purchase.collection.createIndex(
        { discordId: 1 },
        {
            unique: true,
            partialFilterExpression: {
                qrisActive: true,
            },
            name: 'uniq_qris_active_per_discord',
        }
    )

    console.log('[DB] QRIS active purchase protection ready')

    await Purchase.collection.createIndex(
        { transactionId: 1 },
        {
            unique: true,
            name: 'uniq_purchase_transaction_id',
        }
    )

    await FintarEvent.collection.createIndex(
        { eventId: 1 },
        {
            unique: true,
            name: 'uniq_fintar_event_id',
        }
    )

    console.log('[DB] Fintar webhook event idempotency index ready')
    console.log('[DB] Purchase idempotency index ready')

    await Deposit.collection.createIndex(
        { transactionId: 1 },
        {
            unique: true,
            sparse: true,
            name: 'uniq_deposit_transaction_id',
        }
    )

    console.log('[DB] Deposit idempotency index ready')

    await settings.init()
    console.log('[DB] Application settings cache ready')

    await autoRate.sync()
    autoRate.start()
    console.log('[RATE] GTID Buy Rate service initialized')

    const recovery = await Purchase.updateMany(
        {
            paymentStatus: 'paid',
            fulfillmentStatus: {
                $in: ['pending', 'delivering'],
            },
        },
        {
            $set: {
                fulfillmentStatus: 'manual_review',
                lastDeliveryError:
                    'Bot restarted before fulfillment was safely confirmed. Verify delivery manually. Automatic redelivery is disabled.',
            },
        }
    )

    if (recovery.modifiedCount > 0) {
        console.warn(
            `[RECOVERY] ${recovery.modifiedCount} interrupted purchase(s) moved to manual_review`
        )
    } else {
        console.log('[RECOVERY] No interrupted purchases found')
    }

    client.once('ready', async () => {
        await runQrisReconciliation('Startup')

        const qrisReconciliationInterval = setInterval(() => {
            void runQrisReconciliation('Periodic')
        }, 10000)

        qrisReconciliationInterval.unref()

        console.log(
            '[QRIS RECOVERY] Purchase and LICENSE recovery enabled (every 10 seconds)'
        )

        const recoveryCursor = Purchase.find({
            paymentMethod: 'qris',
            paymentStatus: 'paid',
            fulfillmentStatus: 'manual_review',
            qrisDmChannelId: { $type: 'string' },
            qrisDmMessageId: { $type: 'string' },
        }).cursor()

        for await (const purchase of recoveryCursor) {
            await updateQrisDmStatus(
                client,
                purchase,
                'manual_review'
            )
        }

        const licenseIdentityDmRecoveryCursor = LicenseTransferPayment.find({
            paymentMethod: 'qris',
            paymentStatus: { $in: ['paid', 'expired', 'failed'] },
            qrisDmChannelId: { $type: 'string' },
            qrisDmMessageId: { $type: 'string' },
        }).cursor()

        for await (const request of licenseIdentityDmRecoveryCursor) {
            await updateLicenseTransferQrisDmStatus(client, request)
        }
    })

    await client.login(config.token)
    console.log('[BOT] Discord client logged in')

    server = app.listen(PORT, '0.0.0.0', () => {
        console.log(
            `[SERVER] API endpoint running on port:${PORT} (all IPs)`
        )
    })

    server.on('error', error => {
        console.error('[SERVER] API startup failed:', error)
        process.exit(1)
    })
}

start().catch(async error => {
    console.error('[STARTUP] Application startup failed:', error)

    if (server) {
        server.close()
    }

    try {
        await client.destroy()
    } catch (closeError) {
        console.error('[SHUTDOWN] Discord client cleanup failed:', closeError)
    }

    try {
        await mongoose.disconnect()
    } catch (dbError) {
        console.error('[SHUTDOWN] Database cleanup failed:', dbError)
    }

    process.exit(1)
})

process.on('unhandledRejection', err => {
    console.error('[ERROR] Unhandled rejection:', err)
})

process.on('uncaughtException', err => {
    console.error('[ERROR] Uncaught exception:', err)
})
