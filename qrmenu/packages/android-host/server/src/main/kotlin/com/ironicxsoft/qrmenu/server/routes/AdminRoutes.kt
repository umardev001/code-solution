package com.ironicxsoft.qrmenu.server.routes

import com.ironicxsoft.qrmenu.server.Ctx
import com.ironicxsoft.qrmenu.server.Emit
import com.ironicxsoft.qrmenu.server.Images
import com.ironicxsoft.qrmenu.server.License
import com.ironicxsoft.qrmenu.server.Qr
import com.ironicxsoft.qrmenu.server.core.ApiError
import com.ironicxsoft.qrmenu.server.core.Crypto
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.JMap
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.Row
import com.ironicxsoft.qrmenu.server.core.Rules
import com.ironicxsoft.qrmenu.server.core.asMap
import com.ironicxsoft.qrmenu.server.core.long
import com.ironicxsoft.qrmenu.server.core.longOrNull
import com.ironicxsoft.qrmenu.server.core.naturalCompare
import com.ironicxsoft.qrmenu.server.core.notFound
import com.ironicxsoft.qrmenu.server.core.obj
import com.ironicxsoft.qrmenu.server.core.str
import com.ironicxsoft.qrmenu.server.core.strOrNull
import com.ironicxsoft.qrmenu.server.repo.MenuRepo
import com.ironicxsoft.qrmenu.server.repo.Misc
import com.ironicxsoft.qrmenu.server.repo.SettingsRepo
import com.ironicxsoft.qrmenu.server.repo.Tables
import java.io.File

/** Admin endpoints: menu CRUD + photos, tables + QR cards, staff, settings, system info (port of routes/admin.ts). */
object AdminRoutes {
    fun baseUrlFor(host: String, port: Int) = if (port == 80) "http://$host" else "http://$host:$port"

    private val LOCAL_HOST = Regex("^(localhost|127\\.|\\[::1]|::1)", RegexOption.IGNORE_CASE)

    /** Base URL printed in the QR codes: settings.server_url, else the address the admin used, else the first LAN IP. */
    fun resolveServerUrl(ctx: Ctx, a: HandlerArgs): String {
        val configured = SettingsRepo.row(ctx.db).strOrNull("server_url")
        if (!configured.isNullOrEmpty()) return configured.trimEnd('/')
        val host = a.header("host") ?: ""
        if (host.isNotEmpty() && !LOCAL_HOST.containsMatchIn(host)) return "http://$host"
        val ip = ctx.platform.lanAddresses().firstOrNull() ?: "localhost"
        return baseUrlFor(ip, ctx.port)
    }

    private fun menuChanged(ctx: Ctx) {
        SettingsRepo.bumpMenuVersion(ctx.db)
    }

    private val SAFE_COL = Regex("^[a-z_]+$")

    /** Build a dynamic UPDATE from a validated patch (keys come only from strict schemas). */
    private fun patchRow(ctx: Ctx, table: String, id: String, patch: JMap, map: Map<String, (Any?) -> Pair<String, Any?>> = emptyMap()) {
        val sets = ArrayList<String>()
        val vals = ArrayList<Any?>()
        for ((k, v) in patch) {
            val (col, value) = map[k]?.invoke(v) ?: (k to if (v is Boolean) (if (v) 1 else 0) else v)
            require(SAFE_COL.matches(col)) { "bad column" }
            sets.add("$col = ?")
            vals.add(value)
        }
        if (table == "items" || table == "categories") {
            sets.add("updated_at = ?")
            vals.add(ctx.clock.now())
        }
        if (sets.isEmpty()) return
        vals.add(id)
        ctx.db.run("UPDATE $table SET ${sets.joinToString(", ")} WHERE id = ?", *vals.toTypedArray())
    }

    private fun uniqueLabel(ctx: Ctx, label: String, exceptId: String? = null) {
        val clash = ctx.db.get("SELECT id FROM tables WHERE label = ? COLLATE NOCASE AND deleted_at IS NULL AND id IS NOT ?", label, exceptId)
        if (clash != null) throw ApiError("CONFLICT", "Table \"$label\" already exists")
    }

    private fun lastOwnerGuard(ctx: Ctx, user: Row, role: String?, active: Boolean?, deleting: Boolean = false) {
        val losesOwner = user["role"] == "owner" && user.long("active") == 1L && (deleting || active == false || (role != null && role != "owner"))
        if (losesOwner && Misc.activeOwnerCount(ctx.db) <= 1) throw ApiError("CONFLICT", "At least one active Owner is required")
    }

    private fun printerExists(ctx: Ctx, id: String) = ctx.db.get("SELECT 1 x FROM printers WHERE id = ? AND deleted_at IS NULL", id) != null

    private fun variantRow(ctx: Ctx, id: String): Row? = ctx.db.get("SELECT * FROM item_variants WHERE id = ?", id)
    private fun addonRow(ctx: Ctx, id: String): Row? = ctx.db.get("SELECT * FROM item_addons WHERE id = ?", id)
    private fun touchItem(ctx: Ctx, itemId: Any?) = ctx.db.run("UPDATE items SET updated_at = ? WHERE id = ?", ctx.clock.now(), itemId)

    private fun removeUpload(ctx: Ctx, path: String?) {
        if (path.isNullOrEmpty()) return
        val f = File(ctx.uploadsDir, path)
        if (f.canonicalPath.startsWith(ctx.uploadsDir.canonicalPath + File.separator)) f.delete()
    }

    val handlers: Map<String, Handler> = mapOf(
        // ---------------- categories ----------------
        "adminCategoriesList" to { a -> obj("categories" to MenuRepo.listCategories(a.ctx.db)) },

        "adminCategoryCreate" to { a ->
            val ctx = a.ctx
            val body = a.b
            val now = ctx.clock.now()
            body.strOrNull("printer_id")?.let { if (!printerExists(ctx, it)) throw notFound("Printer") }
            val id = Ids.ulid(now)
            val sort = body.longOrNull("sort") ?: ctx.db.long("SELECT COALESCE(MAX(sort), 0) + 10 AS s FROM categories")
            ctx.db.run(
                "INSERT INTO categories (id, name_en, name_ur, sort, active, printer_id, station, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                id, body["name_en"], body.strOrNull("name_ur") ?: "", sort, if (body["active"] == false) 0 else 1, body.strOrNull("printer_id"),
                body.strOrNull("station")?.trim() ?: "", now, now,
            )
            menuChanged(ctx)
            Emit.menu(ctx, "menu")
            obj("category" to MenuRepo.toCategory(MenuRepo.getCategoryRow(ctx.db, id)!!))
        },

        "adminCategoryUpdate" to { a ->
            val ctx = a.ctx
            val id = a.p("id")
            if (MenuRepo.getCategoryRow(ctx.db, id) == null) throw notFound("Category")
            a.b.strOrNull("printer_id")?.let { if (it.isNotEmpty() && !printerExists(ctx, it)) throw notFound("Printer") }
            patchRow(ctx, "categories", id, a.b)
            menuChanged(ctx)
            Emit.menu(ctx, "menu")
            obj("category" to MenuRepo.toCategory(MenuRepo.getCategoryRow(ctx.db, id)!!))
        },

        "adminCategoryDelete" to { a ->
            val ctx = a.ctx
            val cat = MenuRepo.getCategoryRow(ctx.db, a.p("id")) ?: throw notFound("Category")
            val n = ctx.db.long("SELECT COUNT(*) n FROM items WHERE category_id = ?", cat["id"])
            if (n > 0) throw ApiError("CONFLICT", "Category has $n item(s). Move or delete them first.", obj("items" to n))
            ctx.db.tx {
                ctx.db.run("DELETE FROM categories WHERE id = ?", cat["id"])
                Misc.audit(ctx, a.requireStaff().id, "category.delete", "category", cat.str("id"), obj("name" to cat["name_en"]))
                menuChanged(ctx)
            }
            Emit.menu(ctx, "menu")
            obj("ok" to true)
        },

        // ---------------- items ----------------
        "adminItemsList" to { a -> obj("items" to MenuRepo.listItems(a.ctx.db)) },

        "adminItemGet" to { a -> obj("item" to (MenuRepo.getItem(a.ctx.db, a.p("id")) ?: throw notFound("Item"))) },

        "adminItemCreate" to { a ->
            val ctx = a.ctx
            val body = a.b
            val catId = body.str("category_id")
            if (MenuRepo.getCategoryRow(ctx.db, catId) == null) throw notFound("Category")
            val now = ctx.clock.now()
            val id = Ids.ulid(now)
            val sort = body.longOrNull("sort") ?: ctx.db.long("SELECT COALESCE(MAX(sort), 0) + 10 AS s FROM items WHERE category_id = ?", catId)
            ctx.db.run(
                """INSERT INTO items (id, category_id, name_en, name_ur, desc_en, desc_ur, base_price, tags_json, available, sort, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                id, catId, body["name_en"], body.strOrNull("name_ur") ?: "", body.strOrNull("desc_en") ?: "", body.strOrNull("desc_ur") ?: "",
                body.long("base_price"), JsonIO.stringify(body["tags"] ?: emptyList<String>()), if (body["available"] == false) 0 else 1, sort, now, now,
            )
            menuChanged(ctx)
            Emit.menu(ctx, "menu")
            obj("item" to MenuRepo.getItem(ctx.db, id))
        },

        "adminItemUpdate" to { a ->
            val ctx = a.ctx
            val body = a.b
            val id = a.p("id")
            val staff = a.requireStaff()
            val before = MenuRepo.getItemRow(ctx.db, id) ?: throw notFound("Item")
            body.strOrNull("category_id")?.let { if (MenuRepo.getCategoryRow(ctx.db, it) == null) throw notFound("Category") }
            ctx.db.tx {
                patchRow(ctx, "items", id, body, mapOf("tags" to { v -> "tags_json" to JsonIO.stringify(v) }))
                val newPrice = body.longOrNull("base_price")
                if (newPrice != null && newPrice != before.long("base_price")) {
                    Misc.audit(ctx, staff.id, "item.price_change", "item", before.str("id"), obj("name" to before["name_en"], "from" to before["base_price"], "to" to newPrice))
                }
                menuChanged(ctx)
            }
            Emit.menu(ctx, if (body.containsKey("available")) "availability" else "menu", id)
            obj("item" to MenuRepo.getItem(ctx.db, id))
        },

        "adminItemDelete" to { a ->
            val ctx = a.ctx
            val item = MenuRepo.getItemRow(ctx.db, a.p("id")) ?: throw notFound("Item")
            ctx.db.tx {
                ctx.db.run("DELETE FROM items WHERE id = ?", item["id"])
                Misc.audit(ctx, a.requireStaff().id, "item.delete", "item", item.str("id"), obj("name" to item["name_en"], "price" to item["base_price"]))
                menuChanged(ctx)
            }
            removeUpload(ctx, item.strOrNull("image_path"))
            Emit.menu(ctx, "menu")
            obj("ok" to true)
        },

        "adminItemImage" to { a ->
            val ctx = a.ctx
            val item = MenuRepo.getItemRow(ctx.db, a.p("id")) ?: throw notFound("Item")
            val img = Images.processItemImage(ctx.platform, a.body as ByteArray?)
            val dir = File(ctx.uploadsDir, "items")
            dir.mkdirs()
            val file = "items/${item["id"]}-${System.currentTimeMillis().toString(36)}.${img.ext}"
            File(ctx.uploadsDir, file).writeBytes(img.data)
            ctx.db.run("UPDATE items SET image_path = ?, updated_at = ? WHERE id = ?", file, ctx.clock.now(), item["id"])
            removeUpload(ctx, item.strOrNull("image_path"))
            menuChanged(ctx)
            Emit.menu(ctx, "menu", item.str("id"))
            obj("image_url" to MenuRepo.getItem(ctx.db, item.str("id"))!!["image_url"], "bytes" to img.data.size.toLong(), "width" to img.width.toLong(), "height" to img.height.toLong())
        },

        "adminItemImageDelete" to { a ->
            val ctx = a.ctx
            val item = MenuRepo.getItemRow(ctx.db, a.p("id")) ?: throw notFound("Item")
            val path = item.strOrNull("image_path")
            if (!path.isNullOrEmpty()) {
                ctx.db.run("UPDATE items SET image_path = NULL, updated_at = ? WHERE id = ?", ctx.clock.now(), item["id"])
                removeUpload(ctx, path)
                menuChanged(ctx)
                Emit.menu(ctx, "menu", item.str("id"))
            }
            obj("ok" to true)
        },

        // ---------------- variants ----------------
        "adminVariantCreate" to { a ->
            val ctx = a.ctx
            val body = a.b
            val itemId = body.str("item_id")
            if (MenuRepo.getItemRow(ctx.db, itemId) == null) throw notFound("Item")
            val id = Ids.ulid(ctx.clock.now())
            val sort = body.longOrNull("sort") ?: ctx.db.long("SELECT COUNT(*) n FROM item_variants WHERE item_id = ?", itemId)
            ctx.db.run("INSERT INTO item_variants (id, item_id, name_en, name_ur, price, sort) VALUES (?, ?, ?, ?, ?, ?)", id, itemId, body["name_en"], body.strOrNull("name_ur") ?: "", body.long("price"), sort)
            touchItem(ctx, itemId)
            menuChanged(ctx)
            Emit.menu(ctx, "menu", itemId)
            obj("variant" to MenuRepo.toVariant(variantRow(ctx, id)!!))
        },

        "adminVariantUpdate" to { a ->
            val ctx = a.ctx
            val body = a.b
            val id = a.p("id")
            val before = variantRow(ctx, id) ?: throw notFound("Variant")
            ctx.db.tx {
                patchRow(ctx, "item_variants", id, body)
                val price = body.longOrNull("price")
                if (price != null && price != before.long("price")) {
                    Misc.audit(ctx, a.requireStaff().id, "variant.price_change", "variant", before.str("id"), obj("item_id" to before["item_id"], "name" to before["name_en"], "from" to before["price"], "to" to price))
                }
                touchItem(ctx, before["item_id"])
                menuChanged(ctx)
            }
            Emit.menu(ctx, "menu", before.str("item_id"))
            obj("variant" to MenuRepo.toVariant(variantRow(ctx, id)!!))
        },

        "adminVariantDelete" to { a ->
            val ctx = a.ctx
            val v = variantRow(ctx, a.p("id")) ?: throw notFound("Variant")
            ctx.db.run("DELETE FROM item_variants WHERE id = ?", v["id"])
            Misc.audit(ctx, a.requireStaff().id, "variant.delete", "variant", v.str("id"), obj("item_id" to v["item_id"], "name" to v["name_en"]))
            menuChanged(ctx)
            Emit.menu(ctx, "menu", v.str("item_id"))
            obj("ok" to true)
        },

        // ---------------- add-ons ----------------
        "adminAddonCreate" to { a ->
            val ctx = a.ctx
            val body = a.b
            val itemId = body.str("item_id")
            if (MenuRepo.getItemRow(ctx.db, itemId) == null) throw notFound("Item")
            val id = Ids.ulid(ctx.clock.now())
            ctx.db.run(
                "INSERT INTO item_addons (id, item_id, name_en, name_ur, price, max_qty, available) VALUES (?, ?, ?, ?, ?, ?, ?)",
                id, itemId, body["name_en"], body.strOrNull("name_ur") ?: "", body.long("price"), body.longOrNull("max_qty") ?: 1L, if (body["available"] == false) 0 else 1,
            )
            touchItem(ctx, itemId)
            menuChanged(ctx)
            Emit.menu(ctx, "menu", itemId)
            obj("addon" to MenuRepo.toAddon(addonRow(ctx, id)!!))
        },

        "adminAddonUpdate" to { a ->
            val ctx = a.ctx
            val body = a.b
            val id = a.p("id")
            val before = addonRow(ctx, id) ?: throw notFound("Add-on")
            ctx.db.tx {
                patchRow(ctx, "item_addons", id, body)
                val price = body.longOrNull("price")
                if (price != null && price != before.long("price")) {
                    Misc.audit(ctx, a.requireStaff().id, "addon.price_change", "addon", before.str("id"), obj("item_id" to before["item_id"], "name" to before["name_en"], "from" to before["price"], "to" to price))
                }
                touchItem(ctx, before["item_id"])
                menuChanged(ctx)
            }
            Emit.menu(ctx, if (body.containsKey("available")) "availability" else "menu", before.str("item_id"))
            obj("addon" to MenuRepo.toAddon(addonRow(ctx, id)!!))
        },

        "adminAddonDelete" to { a ->
            val ctx = a.ctx
            val ad = addonRow(ctx, a.p("id")) ?: throw notFound("Add-on")
            ctx.db.run("DELETE FROM item_addons WHERE id = ?", ad["id"])
            Misc.audit(ctx, a.requireStaff().id, "addon.delete", "addon", ad.str("id"), obj("item_id" to ad["item_id"], "name" to ad["name_en"]))
            menuChanged(ctx)
            Emit.menu(ctx, "menu", ad.str("item_id"))
            obj("ok" to true)
        },

        // ---------------- tables & QR cards ----------------
        "adminTablesList" to { a -> obj("tables" to Tables.listAdminTables(a.ctx.db, resolveServerUrl(a.ctx, a))) },

        "adminTableCreate" to { a ->
            val ctx = a.ctx
            val body = a.b
            val label = body.str("label")
            uniqueLabel(ctx, label)
            License.assertTablesAllowed(ctx, 1)
            val now = ctx.clock.now()
            val id = Ids.ulid(now)
            val sort = body.longOrNull("sort") ?: ctx.db.long("SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM tables WHERE deleted_at IS NULL")
            ctx.db.run(
                "INSERT INTO tables (id, label, area, seats, qr_token, status, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                id, label, body.strOrNull("area") ?: "", body.longOrNull("seats") ?: 4L, Ids.randomToken(16), "free", sort, now,
            )
            Emit.table(ctx, id)
            obj("table" to Tables.toAdminTable(ctx.db, Tables.getTableRow(ctx.db, id)!!, resolveServerUrl(ctx, a)))
        },

        "adminTableUpdate" to { a ->
            val ctx = a.ctx
            val id = a.p("id")
            if (Tables.getTableRow(ctx.db, id) == null) throw notFound("Table")
            a.b.strOrNull("label")?.let { uniqueLabel(ctx, it, id) }
            patchRow(ctx, "tables", id, a.b)
            Emit.table(ctx, id)
            obj("table" to Tables.toAdminTable(ctx.db, Tables.getTableRow(ctx.db, id)!!, resolveServerUrl(ctx, a)))
        },

        "adminTableDelete" to { a ->
            val ctx = a.ctx
            val t = Tables.getTableRow(ctx.db, a.p("id")) ?: throw notFound("Table")
            if (t["current_session_id"] != null) throw ApiError("CONFLICT", "Table has an open session. Close it first.")
            ctx.db.run("UPDATE tables SET deleted_at = ? WHERE id = ?", ctx.clock.now(), t["id"])
            Misc.audit(ctx, a.requireStaff().id, "table.delete", "table", t.str("id"), obj("label" to t["label"]))
            obj("ok" to true)
        },

        "adminTableRegenerateToken" to { a ->
            val ctx = a.ctx
            val t = Tables.getTableRow(ctx.db, a.p("id")) ?: throw notFound("Table")
            ctx.db.run("UPDATE tables SET qr_token = ? WHERE id = ?", Ids.randomToken(16), t["id"])
            Misc.audit(ctx, a.requireStaff().id, "table.regenerate_qr", "table", t.str("id"), obj("label" to t["label"]))
            obj("table" to Tables.toAdminTable(ctx.db, Tables.getTableRow(ctx.db, t.str("id"))!!, resolveServerUrl(ctx, a)))
        },

        "adminQrCards" to { a ->
            val ctx = a.ctx
            val s = SettingsRepo.row(ctx.db)
            val base = resolveServerUrl(ctx, a)
            val wifi = Rules.wifiQrString(s.str("wifi_ssid"), s.str("wifi_password"), s.str("wifi_type"))
            val wifiSvg = wifi?.let { Qr.svg(it) }
            val rows = ctx.db.all("SELECT * FROM tables WHERE deleted_at IS NULL").sortedWith { x, y ->
                val c = x.long("sort").compareTo(y.long("sort"))
                if (c != 0) c else naturalCompare(x.str("label"), y.str("label"))
            }
            val cards = rows.map { t ->
                val url = Rules.menuUrl(base, t.str("label"), t.str("qr_token"))
                obj(
                    "table_id" to t["id"], "label" to t["label"], "area" to t["area"], "menu_url" to url, "menu_qr_svg" to Qr.svg(url),
                    "wifi_string" to wifi, "wifi_qr_svg" to wifiSvg,
                )
            }
            obj("restaurant_name" to s["restaurant_name"], "restaurant_name_ur" to s["restaurant_name_ur"], "wifi_ssid" to s["wifi_ssid"], "server_url" to base, "cards" to cards)
        },

        // ---------------- users ----------------
        "adminUsersList" to { a ->
            val ctx = a.ctx
            val rows = ctx.db.all("SELECT * FROM users WHERE deleted_at IS NULL").sortedWith { x, y ->
                val c = (Misc.ROLE_ORDER[x.str("role")] ?: 9).compareTo(Misc.ROLE_ORDER[y.str("role")] ?: 9)
                if (c != 0) c else x.str("name").compareTo(y.str("name"), ignoreCase = true)
            }
            obj("users" to rows.map { Misc.toUser(it, ctx.clock.now()) })
        },

        "adminUserCreate" to { a ->
            val ctx = a.ctx
            val body = a.b
            val now = ctx.clock.now()
            val id = Ids.ulid(now)
            ctx.db.run(
                "INSERT INTO users (id, name, role, pin_hash, active, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                id, body["name"], body["role"], Crypto.hashPin(body.str("pin")), if (body["active"] == false) 0 else 1, now,
            )
            Misc.audit(ctx, a.requireStaff().id, "user.create", "user", id, obj("name" to body["name"], "role" to body["role"]))
            obj("user" to Misc.toUser(Misc.getUserRow(ctx.db, id)!!, now))
        },

        "adminUserUpdate" to { a ->
            val ctx = a.ctx
            val body = a.b
            val user = Misc.getUserRow(ctx.db, a.p("id")) ?: throw notFound("User")
            val active = body["active"] as Boolean?
            lastOwnerGuard(ctx, user, body.strOrNull("role"), active)
            val sets = ArrayList<String>()
            val vals = ArrayList<Any?>()
            var bumpTokens = false
            if (body.containsKey("name")) { sets.add("name = ?"); vals.add(body["name"]) }
            val role = body.strOrNull("role")
            if (role != null && role != user["role"]) { sets.add("role = ?"); vals.add(role); bumpTokens = true }
            if (active != null) {
                sets.add("active = ?")
                vals.add(if (active) 1 else 0)
                if (!active) bumpTokens = true
            }
            val pin = body.strOrNull("pin")
            if (pin != null) {
                sets.add("pin_hash = ?"); sets.add("pin_is_default = 0"); sets.add("failed_attempts = 0"); sets.add("locked_until = NULL")
                vals.add(Crypto.hashPin(pin))
                bumpTokens = true
            }
            if (bumpTokens) sets.add("token_version = token_version + 1")
            if (sets.isNotEmpty()) {
                vals.add(user["id"])
                ctx.db.run("UPDATE users SET ${sets.joinToString(", ")} WHERE id = ?", *vals.toTypedArray())
            }
            Misc.audit(ctx, a.requireStaff().id, "user.update", "user", user.str("id"), obj("fields" to body.keys.filter { it != "pin" }, "pin_changed" to (pin != null)))
            obj("user" to Misc.toUser(Misc.getUserRow(ctx.db, user.str("id"))!!, ctx.clock.now()))
        },

        "adminUserDelete" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val user = Misc.getUserRow(ctx.db, a.p("id")) ?: throw notFound("User")
            if (user["id"] == staff.id) throw ApiError("CONFLICT", "You cannot remove yourself")
            lastOwnerGuard(ctx, user, null, null, deleting = true)
            ctx.db.run("UPDATE users SET deleted_at = ?, active = 0, token_version = token_version + 1 WHERE id = ?", ctx.clock.now(), user["id"])
            Misc.audit(ctx, staff.id, "user.delete", "user", user.str("id"), obj("name" to user["name"], "role" to user["role"]))
            obj("ok" to true)
        },

        // ---------------- settings ----------------
        "adminSettingsGet" to { a -> obj("settings" to SettingsRepo.toSettings(SettingsRepo.row(a.ctx.db))) },

        "adminSettingsUpdate" to { a ->
            val ctx = a.ctx
            val body = a.b
            val current = SettingsRepo.toSettings(SettingsRepo.row(ctx.db))
            @Suppress("UNCHECKED_CAST")
            val languages = (body["languages"] ?: current["languages"]) as List<Any?>
            val defaultLang = body["default_lang"] ?: current["default_lang"]
            if (defaultLang !in languages) throw ApiError("VALIDATION_ERROR", "Default language must be one of the menu languages", obj("field" to "default_lang"))
            val row = ctx.db.tx {
                val r = SettingsRepo.update(ctx, body)
                val money = listOf("tax_rate_bp", "tax_inclusive", "tax_on_service_charge", "service_charge_bp", "rounding", "discount_limits").filter { body.containsKey(it) }
                val details = obj("fields" to body.keys.toList())
                if (money.isNotEmpty()) {
                    details["before"] = obj(*money.map { it to current[it] }.toTypedArray())
                    details["after"] = obj(*money.map { it to body[it] }.toTypedArray())
                }
                Misc.audit(ctx, a.requireStaff().id, "settings.update", "settings", null, details)
                r
            }
            Emit.menu(ctx, "settings")
            obj("settings" to SettingsRepo.toSettings(row))
        },

        "adminLogo" to { a ->
            val ctx = a.ctx
            val img = Images.processLogo(ctx.platform, a.body as ByteArray?)
            ctx.uploadsDir.mkdirs()
            val old = SettingsRepo.row(ctx.db).strOrNull("logo_path")
            val file = "logo-${System.currentTimeMillis().toString(36)}.${img.ext}"
            File(ctx.uploadsDir, file).writeBytes(img.data)
            ctx.db.run("UPDATE settings SET logo_path = ?, updated_at = ?, menu_version = menu_version + 1 WHERE id = 1", file, ctx.clock.now())
            removeUpload(ctx, old)
            Emit.menu(ctx, "settings")
            obj("image_url" to SettingsRepo.toSettings(SettingsRepo.row(ctx.db))["logo_url"], "bytes" to img.data.size.toLong(), "width" to img.width.toLong(), "height" to img.height.toLong())
        },

        // ---------------- system ----------------
        "systemInfo" to { a ->
            val ctx = a.ctx
            val online = ctx.hub.onlineDeviceIds()
            val devices = ctx.db.all("SELECT * FROM devices WHERE kind = 'staff' ORDER BY last_seen DESC LIMIT 100").map { Misc.toDevice(it, online) }
            val info = obj(
                "app" to "IronicXsoft QR Menu Server (Version A, Android)",
                "version" to ctx.config.version,
                "ip_addresses" to ctx.platform.lanAddresses(),
                "port" to ctx.port.toLong(),
                "server_url" to resolveServerUrl(ctx, a),
                "data_dir" to ctx.config.dataDir.absolutePath,
                "uptime_s" to (System.currentTimeMillis() - ctx.startedAt) / 1000,
                "server_time" to ctx.clock.now(),
                "license" to License.status(ctx),
                "devices" to devices,
                "ws_clients" to ctx.hub.clients.size.toLong(),
            )
            info["host"] = ctx.hostStatus
            info
        },

        // ---------------- audit log (Phase 5) ----------------
        "adminAudit" to { a ->
            val ctx = a.ctx
            val q = a.query
            val where = ArrayList<String>()
            val args = ArrayList<Any?>()
            q.strOrNull("from")?.let { where.add("a.at >= ?"); args.add(localDayStart(it)) }
            q.strOrNull("to")?.let { where.add("a.at <= ?"); args.add(localDayStart(it, 1) - 1) }
            q.strOrNull("user_id")?.let { where.add("a.user_id = ?"); args.add(it) }
            q.strOrNull("action")?.let {
                if (it.endsWith(".")) { where.add("a.action LIKE ?"); args.add("$it%") } else { where.add("a.action = ?"); args.add(it) }
            }
            q.strOrNull("before")?.let { where.add("a.id < ?"); args.add(it) }
            val limit = q.longOrNull("limit") ?: 100L
            args.add(limit + 1)
            val rows = ctx.db.all(
                """SELECT a.*, u.name user_name, u.role user_role FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
                   ${if (where.isNotEmpty()) "WHERE " + where.joinToString(" AND ") else ""} ORDER BY a.id DESC LIMIT ?""",
                *args.toTypedArray(),
            )
            val page = rows.take(limit.toInt())
            obj(
                "entries" to page.map { r ->
                    obj(
                        "id" to r["id"], "at" to r["at"], "user_id" to r["user_id"], "user_name" to r["user_name"], "user_role" to r["user_role"],
                        "action" to r["action"], "entity" to r["entity"], "entity_id" to r["entity_id"], "details" to safeJson(r.str("details_json")),
                    )
                },
                "next_before" to if (rows.size > limit) page.last()["id"] else null,
            )
        },

        // ---------------- license (Phase 5) ----------------
        "licenseStatus" to { a ->
            License.touch(a.ctx)
            License.status(a.ctx)
        },

        "adminLicense" to { a -> License.admin(a.ctx) },

        "adminLicenseActivate" to { a ->
            val ctx = a.ctx
            val staff = a.requireStaff()
            val p = License.activate(ctx, a.b.str("key"))
            Misc.audit(ctx, staff.id, "license.activate", "license", p.strOrNull("id"), obj("edition" to p["edition"], "tables" to p["tables"], "expires" to p["expires"], "customer" to p["customer"]))
            License.admin(ctx)
        },
    )

    private fun safeJson(s: String): Map<String, Any?> = try {
        when (val v = JsonIO.parse(s)) {
            is Map<*, *> -> v.asMap()
            else -> obj("value" to v)
        }
    } catch (_: Exception) {
        emptyMap()
    }

    /** start of a local calendar day (server time zone), plus `plusDays` */
    private fun localDayStart(iso: String, plusDays: Long = 0): Long =
        java.time.LocalDate.parse(iso).plusDays(plusDays).atStartOfDay(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli()
}
