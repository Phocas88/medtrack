package com.invexiqs.wms.preview;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.DialogInterface;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

public final class MainActivity extends Activity implements DialogInterface.OnDismissListener {
    private static final String WORKSPACE_URL = "__INVEXIQS_WORKSPACE_URL__";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent browser = new Intent(Intent.ACTION_VIEW, Uri.parse(WORKSPACE_URL));
        browser.addCategory(Intent.CATEGORY_BROWSABLE);
        Bundle customTab = new Bundle();
        customTab.putBinder("android.support.customtabs.extra.SESSION", null);
        browser.putExtras(customTab);
        browser.putExtra("android.support.customtabs.extra.TOOLBAR_COLOR", 0xff5a2d7c);

        try {
            startActivity(browser);
            finish();
        } catch (ActivityNotFoundException error) {
            AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("Browser required")
                .setMessage("Install or enable a web browser to open Invexiqs WMS.")
                .setPositiveButton("Close", null)
                .create();
            dialog.setOnDismissListener(this);
            dialog.show();
        }
    }

    @Override
    public void onDismiss(DialogInterface dialog) {
        finish();
    }
}
