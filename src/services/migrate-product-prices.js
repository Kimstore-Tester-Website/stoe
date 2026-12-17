
const Product = require('../models/product')

async function migrateProductPrices() {
    const products = await Product.find({})
        .select('_id priceIDR fiatPrice')
        .lean()

    const operations = []

    for (const product of products) {
        const currentPrice = product.priceIDR

        if (
            Number.isSafeInteger(currentPrice) &&
            currentPrice > 0
        ) {
            continue
        }

        if (
            !Number.isSafeInteger(product.fiatPrice) ||
            product.fiatPrice <= 0
        ) {
            throw new Error(
                `[PRODUCT MIGRATION] Product ${product._id} has invalid fiatPrice. Migration aborted.`
            )
        }

        const filter = {
            _id: product._id,
            fiatPrice: product.fiatPrice,
        }

        if (
            Object.prototype.hasOwnProperty.call(
                product,
                'priceIDR'
            )
        ) {
            filter.priceIDR = currentPrice
        } else {
            filter.priceIDR = { $exists: false }
        }

        operations.push({
            updateOne: {
                filter,
                update: {
                    $set: {
                        priceIDR: product.fiatPrice,
                    },
                },
            },
        })
    }

    if (operations.length === 0) {
        console.log(
            '[PRODUCT MIGRATION] All product IDR prices are already normalized.'
        )
        return
    }

    const result = await Product.bulkWrite(operations)

    console.log(
        `[PRODUCT MIGRATION] Migrated ${result.modifiedCount} product(s) to priceIDR.`
    )
}

module.exports = migrateProductPrices
