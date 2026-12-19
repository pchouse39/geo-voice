package com.geovoice.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicLong;

@CapacitorPlugin(name = "NativeTts")
public class NativeTtsPlugin extends Plugin implements TextToSpeech.OnInitListener {
    private final Object lock = new Object();
    private final AtomicLong utteranceCounter = new AtomicLong(0);
    private TextToSpeech tts;
    private volatile boolean initialized = false;
    private volatile String activeUtteranceId = null;
    private AudioManager audioManager;
    private AudioFocusRequest focusRequest;

    @Override
    public void load() {
        audioManager = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        tts = new TextToSpeech(getContext().getApplicationContext(), this);
        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String utteranceId) {}

            @Override
            public void onDone(String utteranceId) {
                emitFinishedIfCurrent(utteranceId, false, false);
            }

            @Override
            public void onStop(String utteranceId, boolean interrupted) {
                emitFinishedIfCurrent(utteranceId, true, false);
            }

            @Override
            @Deprecated
            public void onError(String utteranceId) {
                emitFinishedIfCurrent(utteranceId, false, true);
            }

            @Override
            public void onError(String utteranceId, int errorCode) {
                emitFinishedIfCurrent(utteranceId, false, true);
            }
        });
    }

    private void emitFinishedIfCurrent(String utteranceId, boolean stopped, boolean error) {
        synchronized (lock) {
            if (activeUtteranceId == null || !activeUtteranceId.equals(utteranceId)) {
                return;
            }
            activeUtteranceId = null;
            abandonAudioFocusLocked();
        }
        JSObject payload = new JSObject();
        payload.put("utteranceId", utteranceId);
        payload.put("stopped", stopped);
        payload.put("error", error);
        notifyListeners("ttsFinished", payload);
    }

    @Override
    public void onInit(int status) {
        if (status != TextToSpeech.SUCCESS || tts == null) {
            initialized = false;
            return;
        }
        int res = tts.setLanguage(Locale.TRADITIONAL_CHINESE);
        if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
            res = tts.setLanguage(Locale.CHINESE);
        }
        initialized = (res != TextToSpeech.LANG_MISSING_DATA && res != TextToSpeech.LANG_NOT_SUPPORTED);
    }

    private void requestDuckingFocusLocked() {
        if (audioManager == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build();
            focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(attrs)
                .build();
            audioManager.requestAudioFocus(focusRequest);
        } else {
            audioManager.requestAudioFocus(
                null,
                AudioManager.STREAM_MUSIC,
                AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
            );
        }
    }

    private void abandonAudioFocusLocked() {
        if (audioManager == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (focusRequest != null) {
                audioManager.abandonAudioFocusRequest(focusRequest);
                focusRequest = null;
            }
        } else {
            audioManager.abandonAudioFocus(null);
        }
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "");
        if (text == null || text.trim().isEmpty()) {
            JSObject ret = new JSObject();
            ret.put("started", false);
            call.resolve(ret);
            return;
        }
        if (!initialized || tts == null) {
            call.reject("Android TextToSpeech 尚未初始化完成或缺少中文語音包");
            return;
        }

        double rate = call.getDouble("rate", 1.02);
        String utteranceId = "geovoice-" + utteranceCounter.incrementAndGet();
        synchronized (lock) {
            activeUtteranceId = utteranceId;
            tts.setSpeechRate((float) Math.max(0.5, Math.min(2.0, rate)));
            requestDuckingFocusLocked();
            tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, utteranceId);
        }

        JSObject ret = new JSObject();
        ret.put("started", true);
        ret.put("utteranceId", utteranceId);
        call.resolve(ret);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        synchronized (lock) {
            activeUtteranceId = null;
            if (tts != null) {
                tts.stop();
            }
            abandonAudioFocusLocked();
        }
        JSObject payload = new JSObject();
        payload.put("stopped", true);
        notifyListeners("ttsFinished", payload);

        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void isSpeaking(PluginCall call) {
        boolean speaking;
        synchronized (lock) {
            speaking = tts != null && tts.isSpeaking();
        }
        JSObject ret = new JSObject();
        ret.put("speaking", speaking);
        call.resolve(ret);
    }

    @Override
    protected void handleOnDestroy() {
        synchronized (lock) {
            activeUtteranceId = null;
            if (tts != null) {
                tts.stop();
                tts.shutdown();
                tts = null;
            }
            abandonAudioFocusLocked();
        }
        super.handleOnDestroy();
    }
}
