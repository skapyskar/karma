package com.karma.app;

import android.os.Bundle;
import android.service.voice.VoiceInteractionSession;
import android.service.voice.VoiceInteractionSessionService;

/** The system assistant entry presents a notification and never launches a compact activity. */
public final class SkarSessionService extends VoiceInteractionSessionService {
    @Override public VoiceInteractionSession onNewSession(Bundle args) {
        return new VoiceInteractionSession(this) {
            @Override public void onPrepareShow(Bundle input, int flags) {
                super.onPrepareShow(input, flags);
                setUiEnabled(false);
            }
            @Override public void onShow(Bundle input, int flags) {
                super.onShow(input, flags);
                KarmaAssistantNotification.openConversation(getContext());
                hide();
            }
        };
    }
}
