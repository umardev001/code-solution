package com.ironicxsoft.qrmenu.host

import android.app.Application

class HostApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Notifications.createChannels(this)
    }
}
