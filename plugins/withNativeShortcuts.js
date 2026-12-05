const fs = require('fs');
const path = require('path');
const {
  withXcodeProject,
  withAndroidManifest,
  withDangerousMod,
  IOSConfig,
} = require('expo/config-plugins');

const IOS_SWIFT_FILENAME = 'NarrateLocationIntent.swift';

function buildIosIntentSwift() {
  return `import AppIntents
import Foundation
import UIKit

@available(iOS 16.0, *)
struct NarrateLocationIntent: AppIntent {
    static var title: LocalizedStringResource = "語音探索附近"
    static var description = IntentDescription("立即定位並使用 GeoVoice 播報目前周邊導覽。")
    static var openAppWhenRun: Bool = true

    func perform() async throws -> some IntentResult {
        if let url = URL(string: "geovoice://narrate") {
            await MainActor.run {
                UIApplication.shared.open(url, options: [:], completionHandler: nil)
            }
        }
        return .result()
    }
}

@available(iOS 16.0, *)
struct GeoVoiceShortcutsProvider: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: NarrateLocationIntent(),
            phrases: [
                "用 \\(.applicationName) 探索附近",
                "開啟 \\(.applicationName) 語音導覽",
                "\\(.applicationName) 這裡有什麼"
            ],
            shortTitle: "語音探索附近",
            systemImageName: "waveform.circle.fill"
        )
    }
}
`;
}

function buildAndroidTileKotlin(packageName) {
  return `package ${packageName}

import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import androidx.annotation.RequiresApi

@RequiresApi(Build.VERSION_CODES.N)
class GeoVoiceTileService : TileService() {

    override fun onStartListening() {
        super.onStartListening()
        qsTile?.apply {
            state = Tile.STATE_INACTIVE
            label = "GeoVoice 導覽"
            updateTile()
        }
    }

    override fun onClick() {
        super.onClick()
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse("geovoice://narrate")).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val pendingIntent = PendingIntent.getActivity(
                this,
                0,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            startActivityAndCollapse(pendingIntent)
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }
}
`;
}

/**
 * iOS：寫入 NarrateLocationIntent.swift 並透過 withXcodeProject 加入編譯清單。
 */
function withIosAppIntents(config) {
  config = withDangerousMod(config, [
    'ios',
    async (modConfig) => {
      const projectName = modConfig.modRequest.projectName || 'GeoVoice';
      const targetDir = path.join(
        modConfig.modRequest.platformProjectRoot,
        projectName
      );
      fs.mkdirSync(targetDir, { recursive: true });
      const swiftPath = path.join(targetDir, IOS_SWIFT_FILENAME);
      fs.writeFileSync(swiftPath, buildIosIntentSwift(), 'utf8');
      return modConfig;
    },
  ]);

  config = withXcodeProject(config, (modConfig) => {
    const xcodeProject = modConfig.modResults;
    const projectName = modConfig.modRequest.projectName || 'GeoVoice';
    const relativePath = `${projectName}/${IOS_SWIFT_FILENAME}`;

    const hasFile = xcodeProject.hasFile(relativePath);
    if (!hasFile) {
      const group = IOSConfig.XcodeUtils.ensureGroupRecursively(
        xcodeProject,
        projectName
      );
      const targetUuid = xcodeProject.getFirstTarget().uuid;
      xcodeProject.addSourceFile(
        relativePath,
        { target: targetUuid },
        group.uuid
      );
    }

    return modConfig;
  });

  return config;
}

/**
 * Android：寫入 GeoVoiceTileService.kt 並透過 withAndroidManifest 注入快速設定磁貼服務。
 */
function withAndroidQuickTile(config) {
  const packageName =
    config.android?.package || 'com.geovoice.app';

  config = withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const pkgPath = packageName.replace(/\./g, path.sep);
      const javaDir = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'src',
        'main',
        'java',
        pkgPath
      );
      fs.mkdirSync(javaDir, { recursive: true });
      fs.writeFileSync(
        path.join(javaDir, 'GeoVoiceTileService.kt'),
        buildAndroidTileKotlin(packageName),
        'utf8'
      );
      return modConfig;
    },
  ]);

  config = withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults;
    const application = manifest.manifest.application?.[0];
    if (!application) return modConfig;

    application.service = application.service || [];
    const serviceName = '.GeoVoiceTileService';
    const alreadyExists = application.service.some(
      (svc) => svc.$?.['android:name'] === serviceName
    );

    if (!alreadyExists) {
      application.service.push({
        $: {
          'android:name': serviceName,
          'android:label': 'GeoVoice 導覽',
          'android:icon': '@mipmap/ic_launcher',
          'android:permission': 'android.permission.BIND_QUICK_SETTINGS_TILE',
          'android:exported': 'true',
        },
        'intent-filter': [
          {
            action: [
              {
                $: {
                  'android:name':
                    'android.service.quicksettings.action.QS_TILE',
                },
              },
            ],
          },
        ],
      });
    }

    return modConfig;
  });

  return config;
}

module.exports = function withNativeShortcuts(config) {
  config = withIosAppIntents(config);
  config = withAndroidQuickTile(config);
  return config;
};
