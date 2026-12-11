package com.ironicxsoft.qrmenu.server.repo

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.core.Db
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.Rules
import com.ironicxsoft.qrmenu.server.core.asList
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.bool
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull

/** Restaurant settings (port of repo/settings.ts) */
object SettingsRepo {
    fun row(db: Db): Row = db.get("SELECT * FROM settings WHERE id = 1")!!

    fun uploadUrl(path: String?, version: Any?): String? = path?.let { "/uploads/$it?v=$version" }

    fun toSettings(r: Row) = obj(
        "restaurant_name" to r["restaurant_name"],
        "restaurant_name_ur" to r["restaurant_name_ur"],
        "logo_url" to uploadUrl(r.strOrNull("logo_path"), r["updated_at"]),
        "address" to r["address"],
        "phone" to r["phone"],
        "ntn" to r["ntn"],
        "currency" to r["currency"],
        "tax_rate_bp" to r["tax_rate_bp"],
        "tax_inclusive" to r.bool("tax_inclusive"),
        "tax_on_service_charge" to r.bool("tax_on_service_charge"),
        "service_charge_bp" to r["service_charge_bp"],
        "rounding" to r["rounding"],
        "order_approval" to r["order_approval"],
        "languages" to JsonIO.parse(r.str("languages")),
        "default_lang" to r["default_lang"],
        "show_unavailable_items" to r.bool("show_unavailable_items"),
        "wifi_ssid" to r["wifi_ssid"],
        "wifi_password" to r["wifi_password"],
        "wifi_type" to r["wifi_type"],
        "discount_limits" to JsonIO.parse(r.str("discount_limits_json")),
        "server_url" to r["server_url"],
        "bill_footer" to r["bill_footer"],
        "slip_lang" to r["slip_lang"],
        "updated_at" to r["updated_at"],
    )

    fun restaurantInfo(r: Row): Map<String, Any?> {
        val s = toSettings(r)
        return obj(
            "name" to s["restaurant_name"],
            "name_ur" to s["restaurant_name_ur"],
            "logo_url" to s["logo_url"],
            "address" to s["address"],
            "phone" to s["phone"],
            "currency" to s["currency"],
            "languages" to s["languages"],
            "default_lang" to s["default_lang"],
            "tax_inclusive" to s["tax_inclusive"],
            "tax_rate_bp" to s["tax_rate_bp"],
            "service_charge_bp" to s["service_charge_bp"],
        )
    }

    private val BOOL_FIELDS = setOf("tax_inclusive", "tax_on_service_charge", "show_unavailable_items")
    private val COLUMN = Regex("^[a-z_]+$")

    /** patch keys were checked by the contract schema (strict object) */
    fun update(ctx: Ctx, patch: JMap): Row {
        val sets = ArrayList<String>()
        val values = ArrayList<Any?>()
        for ((key, value) in patch) {
            require(COLUMN.matches(key)) { "bad settings key" }
            when {
                key == "languages" -> { sets.add("languages = ?"); values.add(JsonIO.stringify(value)) }
                key == "discount_limits" -> { sets.add("discount_limits_json = ?"); values.add(JsonIO.stringify(value)) }
                key in BOOL_FIELDS -> { sets.add("$key = ?"); values.add(if (value == true) 1 else 0) }
                else -> { sets.add("$key = ?"); values.add(value) }
            }
        }
        sets.add("updated_at = ?")
        sets.add("menu_version = menu_version + 1")
        values.add(ctx.clock.now())
        ctx.db.run("UPDATE settings SET ${sets.joinToString(", ")} WHERE id = 1", *values.toTypedArray())
        return row(ctx.db)
    }

    /** bump the menu version (ETag) after any menu change */
    fun bumpMenuVersion(db: Db): Long {
        db.run("UPDATE settings SET menu_version = menu_version + 1 WHERE id = 1")
        return db.long("SELECT menu_version FROM settings WHERE id = 1")
    }

    fun discountLimits(r: Row): JMap = JsonIO.parse(r.str("discount_limits_json")).asMap()
    fun languages(r: Row): List<String> = JsonIO.parse(r.str("languages")).asList().map { it as String }
    fun lang(v: Any?): String = if (v == "ur") "ur" else "en"
    @Suppress("unused") private val keep = Rules
}

/** Menu: categories, items, sizes and add-ons (port of repo/menu.ts) */
object MenuRepo {
    fun toCategory(r: Row, lang: String = "en") = obj(
        "id" to r["id"], "name_en" to r["name_en"], "name_ur" to r["name_ur"],
        "name" to Rules.pickLang(r.str("name_en"), r.strOrNull("name_ur"), lang),
        "sort" to r["sort"], "active" to r.bool("active"), "printer_id" to r["printer_id"], "station" to (r["station"] ?: ""),
    )

    fun toVariant(r: Row, lang: String = "en") = obj(
        "id" to r["id"], "item_id" to r["item_id"], "name_en" to r["name_en"], "name_ur" to r["name_ur"],
        "name" to Rules.pickLang(r.str("name_en"), r.strOrNull("name_ur"), lang), "price" to r["price"], "sort" to r["sort"],
    )

    fun toAddon(r: Row, lang: String = "en") = obj(
        "id" to r["id"], "item_id" to r["item_id"], "name_en" to r["name_en"], "name_ur" to r["name_ur"],
        "name" to Rules.pickLang(r.str("name_en"), r.strOrNull("name_ur"), lang), "price" to r["price"],
        "max_qty" to r["max_qty"], "available" to r.bool("available"),
    )

    fun toItem(r: Row, variants: List<Row>, addons: List<Row>, lang: String = "en") = obj(
        "id" to r["id"],
        "category_id" to r["category_id"],
        "name_en" to r["name_en"],
        "name_ur" to r["name_ur"],
        "name" to Rules.pickLang(r.str("name_en"), r.strOrNull("name_ur"), lang),
        "desc_en" to r["desc_en"],
        "desc_ur" to r["desc_ur"],
        "desc" to Rules.pickLang(r.str("desc_en"), r.strOrNull("desc_ur"), lang),
        "base_price" to r["base_price"],
        "image_url" to SettingsRepo.uploadUrl(r.strOrNull("image_path"), r["updated_at"]),
        "tags" to JsonIO.parse(r.str("tags_json")),
        "available" to r.bool("available"),
        "sort" to r["sort"],
        "variants" to variants.map { toVariant(it, lang) },
        "addons" to addons.map { toAddon(it, lang) },
        "updated_at" to r["updated_at"],
    )

    fun listCategories(db: Db, activeOnly: Boolean = false, lang: String = "en"): List<Map<String, Any?>> =
        db.all("SELECT * FROM categories ${if (activeOnly) "WHERE active = 1" else ""} ORDER BY sort, name_en").map { toCategory(it, lang) }

    /**
     * @param publicOnly customer menu: only active categories, available add-ons
     * @param includeUnavailable customer menu: include out-of-stock items (shown greyed)
     */
    fun listItems(db: Db, lang: String = "en", publicOnly: Boolean = false, includeUnavailable: Boolean = false): List<Map<String, Any?>> {
        val where = ArrayList<String>()
        if (publicOnly) {
            where.add("c.active = 1")
            if (!includeUnavailable) where.add("i.available = 1")
        }
        val rows = db.all(
            """SELECT i.* FROM items i JOIN categories c ON c.id = i.category_id
               ${if (where.isNotEmpty()) "WHERE " + where.joinToString(" AND ") else ""}
               ORDER BY c.sort, c.name_en, i.sort, i.name_en""",
        )
        val variants = db.all("SELECT * FROM item_variants ORDER BY sort, price").groupBy { it.str("item_id") }
        val addons = db.all("SELECT * FROM item_addons ${if (publicOnly) "WHERE available = 1" else ""} ORDER BY price, name_en").groupBy { it.str("item_id") }
        return rows.map { toItem(it, variants[it.str("id")] ?: emptyList(), addons[it.str("id")] ?: emptyList(), lang) }
    }

    fun getItemRow(db: Db, id: String): Row? = db.get("SELECT * FROM items WHERE id = ?", id)

    fun getItem(db: Db, id: String, lang: String = "en"): Map<String, Any?>? {
        val r = getItemRow(db, id) ?: return null
        val v = db.all("SELECT * FROM item_variants WHERE item_id = ? ORDER BY sort, price", id)
        val a = db.all("SELECT * FROM item_addons WHERE item_id = ? ORDER BY price, name_en", id)
        return toItem(r, v, a, lang)
    }

    fun getCategoryRow(db: Db, id: String): Row? = db.get("SELECT * FROM categories WHERE id = ?", id)
}
