package com.ironicxsoft.qrmenu.server

import com.ironicxsoft.qrmenu.server.core.Crypto
import com.ironicxsoft.qrmenu.server.core.Ids
import com.ironicxsoft.qrmenu.server.core.JsonIO
import com.ironicxsoft.qrmenu.server.core.Migrations
import com.ironicxsoft.qrmenu.server.core.obj
import java.util.concurrent.ConcurrentHashMap

/** First-run owner, demo data and the fixed fixture used by tests/api-contract (port of seed.ts). */
object Seed {
    const val DEFAULT_OWNER_PIN = "1234"

    /** On first start: create the Owner so someone can log in (the setup wizard asks for a new PIN). */
    fun ensureOwner(ctx: Ctx, pin: String = System.getenv("QRMENU_OWNER_PIN") ?: DEFAULT_OWNER_PIN): Boolean {
        val n = ctx.db.long("SELECT COUNT(*) n FROM users WHERE deleted_at IS NULL")
        if (n > 0) return false
        ctx.db.run(
            "INSERT INTO users (id, name, role, pin_hash, active, created_at, pin_is_default) VALUES (?, ?, ?, ?, 1, ?, ?)",
            Ids.ulid(ctx.clock.now()), "Owner", "owner", Crypto.hashPin(pin), ctx.clock.now(), if (pin == DEFAULT_OWNER_PIN) 1 else 0,
        )
        return true
    }

    class Staff(val name: String, val role: String, val pin: String)

    val DEMO_STAFF = listOf(
        Staff("Owner", "owner", "1234"),
        Staff("Ahmed (Manager)", "manager", "2222"),
        Staff("Sana (Cashier)", "cashier", "3333"),
        Staff("Bilal (Waiter)", "waiter", "4444"),
        Staff("Kitchen", "kitchen", "5555"),
    )

    /** scrypt is slow on purpose; the demo PINs are hashed once per process (each hash has its own salt) */
    private val demoHashes = ConcurrentHashMap<String, String>()

    private class Item(
        val en: String, val ur: String, val price: Long,
        val descEn: String = "", val descUr: String = "",
        val tags: List<String> = emptyList(),
        val variants: List<Triple<String, String, Long>> = emptyList(),
        /** en, ur, price, max qty */
        val addons: List<Addon> = emptyList(),
    )
    private class Addon(val en: String, val ur: String, val price: Long, val max: Long)
    private class Cat(val en: String, val ur: String, val items: List<Item>)

    private val DEMO_MENU = listOf(
        Cat(
            "BBQ", "باربی کیو",
            listOf(
                Item("Chicken Tikka", "چکن تکہ", 65000, "Charcoal grilled leg piece with mint chutney", "کوئلے پر بنا لیگ پیس، پودینے کی چٹنی کے ساتھ", listOf("popular")),
                Item("Seekh Kabab (4 pcs)", "سیخ کباب (4 عدد)", 55000, "Beef mince kababs, onion salad", "بیف قیمہ کباب، پیاز کا سلاد", listOf("spicy", "popular")),
                Item("Malai Boti", "ملائی بوٹی", 75000, "Creamy boneless chicken cubes", "کریمی بون لیس چکن", listOf("new")),
            ),
        ),
        Cat(
            "Karahi", "کڑاہی",
            listOf(
                Item(
                    "Chicken Karahi", "چکن کڑاہی", 140000, "Tomato, green chilli, ginger. Served with naan", "ٹماٹر، ہری مرچ، ادرک۔ نان کے ساتھ", listOf("spicy"),
                    variants = listOf(Triple("Half", "ہاف", 140000L), Triple("Full", "فل", 260000L)),
                ),
                Item(
                    "Mutton Karahi", "مٹن کڑاہی", 240000, "Slow cooked mutton in desi ghee", "دیسی گھی میں پکا مٹن", listOf("popular"),
                    variants = listOf(Triple("Half", "ہاف", 240000L), Triple("Full", "فل", 460000L)),
                ),
            ),
        ),
        Cat(
            "Burgers", "برگر",
            listOf(
                Item(
                    "Zinger Burger", "زنگر برگر", 55000, "Crispy fried chicken fillet, lettuce, mayo", "کرسپی چکن فلے، سلاد، میونیز", listOf("popular"),
                    addons = listOf(Addon("Extra Cheese", "اضافی پنیر", 10000, 2), Addon("Jalapenos", "ہلاپینو", 6000, 1)),
                ),
                Item(
                    "Beef Smash Burger", "بیف اسمیش برگر", 85000, "Double smashed patty, cheddar, pickles", "ڈبل پیٹی، چیڈر، اچار", listOf("new"),
                    addons = listOf(Addon("Extra Cheese", "اضافی پنیر", 10000, 2)),
                ),
            ),
        ),
        Cat(
            "Pizza", "پیزا",
            listOf(
                Item(
                    "Chicken Fajita Pizza", "چکن فاہیتا پیزا", 75000, "Fajita chicken, capsicum, onion, mozzarella", "فاہیتا چکن، شملہ مرچ، پیاز، موزریلا", listOf("popular"),
                    variants = listOf(Triple("Small", "چھوٹا", 75000L), Triple("Medium", "درمیانہ", 135000L), Triple("Large", "بڑا", 185000L)),
                    addons = listOf(Addon("Extra Cheese", "اضافی پنیر", 15000, 2), Addon("Olives", "زیتون", 8000, 1)),
                ),
            ),
        ),
        Cat(
            "Drinks", "مشروبات",
            listOf(
                Item("Mint Margarita", "منٹ مارگریٹا", 35000, "Fresh mint, lemon, crushed ice", "تازہ پودینہ، لیموں، برف"),
                Item("Soft Drink", "سافٹ ڈرنک", 12000, variants = listOf(Triple("Regular", "ریگولر", 12000L), Triple("1.5 Litre", "ڈیڑھ لیٹر", 30000L))),
                Item("Doodh Patti Chai", "دودھ پتی چائے", 12000, "Strong milk tea", "کڑک دودھ پتی", listOf("popular")),
            ),
        ),
        Cat(
            "Desserts", "میٹھا",
            listOf(
                Item("Kheer", "کھیر", 25000, "Rice pudding with pistachio", "پستے والی کھیر"),
                Item("Gulab Jamun (2 pcs)", "گلاب جامن (2 عدد)", 20000),
            ),
        ),
    )

    /** Delete every row of every data table and reset settings (tests + "factory reset"). */
    fun wipeData(ctx: Ctx) {
        ctx.db.tx {
            ctx.db.pragma("defer_foreign_keys = ON")
            for (t in Migrations.DATA_TABLES) ctx.db.run("DELETE FROM $t")
            ctx.db.run("DELETE FROM settings")
            ctx.db.run("INSERT INTO settings (id, updated_at) VALUES (1, ?)", ctx.clock.now())
        }
    }

    /** Load demo staff, settings, menu and tables. Returns the fixture with ids (and plain PINs for tests). */
    fun seedDemo(ctx: Ctx, tables: Int = 8): Map<String, Any?> {
        val now = ctx.clock.now()
        val users = ArrayList<Map<String, Any?>>()
        val tableList = ArrayList<Map<String, Any?>>()
        val categories = ArrayList<Map<String, Any?>>()
        val items = ArrayList<Map<String, Any?>>()
        val hashes = DEMO_STAFF.associate { s -> s.pin to demoHashes.getOrPut(s.pin) { Crypto.hashPin(s.pin) } }
        ctx.db.tx {
            ctx.db.run(
                """UPDATE settings SET restaurant_name = ?, restaurant_name_ur = ?, address = ?, phone = ?, currency = 'Rs',
                   tax_rate_bp = 1600, service_charge_bp = 0, rounding = 100, wifi_ssid = ?, wifi_password = ?, wifi_type = 'WPA', setup_done = 1,
                   updated_at = ? WHERE id = 1""",
                "City Cafe & Grill", "سٹی کیفے اینڈ گرل", "Main Boulevard, Lahore", "0300-1234567", "CityCafe-Guest", "chai1234", now,
            )
            for (s in DEMO_STAFF) {
                val id = Ids.ulid(ctx.clock.now())
                ctx.db.run("INSERT INTO users (id, name, role, pin_hash, active, created_at) VALUES (?, ?, ?, ?, 1, ?)", id, s.name, s.role, hashes[s.pin], now)
                users.add(obj("id" to id, "name" to s.name, "role" to s.role, "pin" to s.pin))
            }
            seedMenu(ctx, categories, items)
            for (i in 1..tables) {
                val id = Ids.ulid(ctx.clock.now())
                val token = Ids.randomToken(16)
                ctx.db.run(
                    "INSERT INTO tables (id, label, area, seats, qr_token, status, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                    id, i.toString(), if (i <= 6) "Hall" else "Family", if (i <= 6) 4 else 6, token, "free", i, now,
                )
                tableList.add(obj("id" to id, "label" to i.toString(), "qr_token" to token))
            }
            ctx.db.run("UPDATE settings SET menu_version = menu_version + 1")
        }
        return obj("users" to users, "tables" to tableList, "categories" to categories, "items" to items)
    }

    /** The demo menu (6 categories, 13 items). Also offered as a "sample menu" by the setup wizard. */
    fun seedMenu(ctx: Ctx, categories: MutableList<Map<String, Any?>> = ArrayList(), items: MutableList<Map<String, Any?>> = ArrayList()) {
        val now = ctx.clock.now()
        DEMO_MENU.forEachIndexed { ci, cat ->
            val catId = Ids.ulid(ctx.clock.now())
            ctx.db.run("INSERT INTO categories (id, name_en, name_ur, sort, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)", catId, cat.en, cat.ur, (ci + 1) * 10, now, now)
            categories.add(obj("id" to catId, "name_en" to cat.en))
            cat.items.forEachIndexed { ii, it ->
                val itemId = Ids.ulid(ctx.clock.now())
                ctx.db.run(
                    """INSERT INTO items (id, category_id, name_en, name_ur, desc_en, desc_ur, base_price, tags_json, available, sort, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)""",
                    itemId, catId, it.en, it.ur, it.descEn, it.descUr, it.price, JsonIO.stringify(it.tags), (ii + 1) * 10, now, now,
                )
                val variantIds = ArrayList<String>()
                val addonIds = ArrayList<String>()
                it.variants.forEachIndexed { vi, (en, ur, price) ->
                    val id = Ids.ulid(ctx.clock.now())
                    ctx.db.run("INSERT INTO item_variants (id, item_id, name_en, name_ur, price, sort) VALUES (?, ?, ?, ?, ?, ?)", id, itemId, en, ur, price, vi)
                    variantIds.add(id)
                }
                for (a in it.addons) {
                    val id = Ids.ulid(ctx.clock.now())
                    ctx.db.run("INSERT INTO item_addons (id, item_id, name_en, name_ur, price, max_qty, available) VALUES (?, ?, ?, ?, ?, ?, 1)", id, itemId, a.en, a.ur, a.price, a.max)
                    addonIds.add(id)
                }
                items.add(obj("id" to itemId, "name_en" to it.en, "category_id" to catId, "base_price" to it.price, "variant_ids" to variantIds, "addon_ids" to addonIds))
            }
        }
    }
}
