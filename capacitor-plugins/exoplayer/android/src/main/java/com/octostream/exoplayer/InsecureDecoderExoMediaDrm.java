package com.octostream.exoplayer;

import android.media.DeniedByServerException;
import android.media.MediaCryptoException;
import android.media.MediaDrmException;
import android.media.NotProvisionedException;
import android.os.PersistableBundle;

import androidx.annotation.Nullable;
import androidx.media3.common.DrmInitData;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.decoder.CryptoConfig;
import androidx.media3.exoplayer.analytics.PlayerId;
import androidx.media3.exoplayer.drm.ExoMediaDrm;
import androidx.media3.exoplayer.drm.FrameworkMediaDrm;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Delegado de {@link FrameworkMediaDrm} que reporta {@code requiresSecureDecoder=false}.
 *
 * ClearKey es un CDM software (nivel L3), pero el MediaDrm de ClearKey en
 * Pixel/Tensor reporta requiresSecureDecoderComponent=true; ExoPlayer entonces
 * configura el codec por el camino "secure" y c2.exynos.*.decoder muere con
 * ERROR_DRM_CANNOT_HANDLE (0xfffff82a) al primer buffer cifrado. Forzando el
 * camino no-seguro el codec decodifica en buffers normales y el CDM descifra
 * igualmente (es software).
 */
@UnstableApi
public final class InsecureDecoderExoMediaDrm implements ExoMediaDrm {

    public static final ExoMediaDrm.Provider PROVIDER = uuid -> {
        try {
            return new InsecureDecoderExoMediaDrm(FrameworkMediaDrm.newInstance(uuid));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    };

    private final FrameworkMediaDrm delegate;

    private InsecureDecoderExoMediaDrm(FrameworkMediaDrm delegate) {
        this.delegate = delegate;
    }

    @Override
    public boolean requiresSecureDecoder(byte[] sessionId, String mimeType) {
        return false;
    }

    @Override
    public void setOnEventListener(@Nullable OnEventListener listener) {
        delegate.setOnEventListener(listener);
    }

    @Override
    public void setOnKeyStatusChangeListener(@Nullable OnKeyStatusChangeListener listener) {
        delegate.setOnKeyStatusChangeListener(listener);
    }

    @Override
    public void setOnExpirationUpdateListener(@Nullable OnExpirationUpdateListener listener) {
        delegate.setOnExpirationUpdateListener(listener);
    }

    @Override
    public byte[] openSession() throws MediaDrmException {
        return delegate.openSession();
    }

    @Override
    public void closeSession(byte[] sessionId) {
        delegate.closeSession(sessionId);
    }

    @Override
    public void setPlayerIdForSession(byte[] sessionId, PlayerId playerId) {
        delegate.setPlayerIdForSession(sessionId, playerId);
    }

    @Override
    public KeyRequest getKeyRequest(byte[] sessionId, List<DrmInitData.SchemeData> schemeDatas,
                                    int keyType, HashMap<String, String> optionalParameters)
            throws NotProvisionedException {
        return delegate.getKeyRequest(sessionId, schemeDatas, keyType, optionalParameters);
    }

    @Override
    @Nullable
    public byte[] provideKeyResponse(byte[] sessionId, byte[] response)
            throws NotProvisionedException, DeniedByServerException {
        return delegate.provideKeyResponse(sessionId, response);
    }

    @Override
    public ProvisionRequest getProvisionRequest() {
        return delegate.getProvisionRequest();
    }

    @Override
    public void provideProvisionResponse(byte[] response) throws DeniedByServerException {
        delegate.provideProvisionResponse(response);
    }

    @Override
    public Map<String, String> queryKeyStatus(byte[] sessionId) {
        return delegate.queryKeyStatus(sessionId);
    }

    @Override
    public void acquire() {
        delegate.acquire();
    }

    @Override
    public void release() {
        delegate.release();
    }

    @Override
    public void restoreKeys(byte[] sessionId, byte[] keySetId) {
        delegate.restoreKeys(sessionId, keySetId);
    }

    @Override
    @Nullable
    public PersistableBundle getMetrics() {
        return delegate.getMetrics();
    }

    @Override
    public String getPropertyString(String propertyName) {
        return delegate.getPropertyString(propertyName);
    }

    @Override
    public byte[] getPropertyByteArray(String propertyName) {
        return delegate.getPropertyByteArray(propertyName);
    }

    @Override
    public void setPropertyString(String propertyName, String value) {
        delegate.setPropertyString(propertyName, value);
    }

    @Override
    public void setPropertyByteArray(String propertyName, byte[] value) {
        delegate.setPropertyByteArray(propertyName, value);
    }

    @Override
    public CryptoConfig createCryptoConfig(byte[] sessionId) throws MediaCryptoException {
        return delegate.createCryptoConfig(sessionId);
    }

    @Override
    public int getCryptoType() {
        return delegate.getCryptoType();
    }
}
