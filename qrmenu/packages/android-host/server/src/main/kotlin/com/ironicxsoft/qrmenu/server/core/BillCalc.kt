package com.ironicxsoft.qrmenu.server.core

import com.ironicxsoft.qrmenu.server.core.Money.BP_100_PERCENT
import com.ironicxsoft.qrmenu.server.core.Money.mulDivRound
import com.ironicxsoft.qrmenu.server.core.Money.percentOf
import com.ironicxsoft.qrmenu.server.core.Money.roundToStep

/**
 * Bill calculation (spec Section 5), exactly packages/shared/src/bill.ts:
 *   Total = round( (S - D) + SC + T ),  SC = (S - D) * sc% (dine-in only),
 *   T = (S - D + SC) * tax%  (SC part only if tax_on_service_charge)
 * Integer paisa and basis points only. Tested against the same vectors as the TS code.
 */
object BillCalc {
    class Settings(val taxRateBp: Long, val taxInclusive: Boolean, val taxOnServiceCharge: Boolean, val serviceChargeBp: Long, val rounding: Long)

    class Discount(val type: String, val value: Long)

    fun lineUnitPrice(basePrice: Long, variantPrice: Long?, addons: List<Pair<Long, Long>> = emptyList()): Long {
        var unit = variantPrice ?: basePrice
        for ((price, qty) in addons) unit += price * qty
        return unit
    }

    fun lineTotal(unitPrice: Long, qty: Long): Long = unitPrice * qty

    /** D for subtotal S: never more than S, never negative */
    fun discountAmount(subtotal: Long, discount: Discount?): Long {
        if (discount == null || discount.value <= 0) return 0
        val d = if (discount.type == "percent") percentOf(subtotal, minOf(discount.value, BP_100_PERCENT)) else discount.value
        return maxOf(0, minOf(d, subtotal))
    }

    /** discount as basis points of the subtotal (role discount limits) */
    fun discountPercentBp(subtotal: Long, discount: Discount?): Long {
        if (discount == null || subtotal <= 0) return 0
        if (discount.type == "percent") return discount.value
        return mulDivRound(minOf(discount.value, subtotal), BP_100_PERCENT, subtotal)
    }

    fun calculate(subtotal: Long, discount: Discount?, orderType: String, s: Settings): Map<String, Any?> {
        require(subtotal >= 0) { "subtotal must be >= 0" }
        val disc = if (discount != null && discount.value > 0) discount else null
        val d = discountAmount(subtotal, disc)
        val base = subtotal - d
        val sc = if (orderType == "dine_in") percentOf(base, s.serviceChargeBp) else 0
        var taxIncluded = 0L
        val taxAdded: Long
        if (s.taxInclusive) {
            val netGoods = mulDivRound(base, BP_100_PERCENT, BP_100_PERCENT + s.taxRateBp)
            taxIncluded = base - netGoods
            taxAdded = if (s.taxOnServiceCharge) percentOf(sc, s.taxRateBp) else 0
        } else {
            val taxBase = base + (if (s.taxOnServiceCharge) sc else 0)
            taxAdded = percentOf(taxBase, s.taxRateBp)
        }
        val gross = base + sc + taxAdded
        val total = roundToStep(gross, s.rounding)
        return obj(
            "subtotal" to subtotal,
            "discount_type" to disc?.type,
            "discount_value" to (disc?.value ?: 0L),
            "discount_amount" to d,
            "net_subtotal" to base,
            "service_charge" to sc,
            "tax" to taxIncluded + taxAdded,
            "tax_included" to taxIncluded,
            "tax_added" to taxAdded,
            "gross_total" to gross,
            "rounding" to total - gross,
            "total" to total,
        )
    }

    /** highest discount (bp) a role may give without approval; null = unlimited (Owner) */
    fun discountLimitBp(role: String, limits: JMap): Long? {
        if (Contract.can(role, "discount.unlimited")) return null
        if (!Contract.can(role, "discount.give")) return 0
        return if (role == "manager") limits.long("manager_bp") else limits.long("cashier_bp")
    }

    fun settingsOf(r: Row) = Settings(
        taxRateBp = r.long("tax_rate_bp"),
        taxInclusive = r.bool("tax_inclusive"),
        taxOnServiceCharge = r.bool("tax_on_service_charge"),
        serviceChargeBp = r.long("service_charge_bp"),
        rounding = r.long("rounding"),
    )
}
