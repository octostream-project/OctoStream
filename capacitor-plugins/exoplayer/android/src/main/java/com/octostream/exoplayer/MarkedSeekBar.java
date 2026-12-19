package com.octostream.exoplayer;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.util.AttributeSet;
import androidx.appcompat.widget.AppCompatSeekBar;
import java.util.ArrayList;
import java.util.List;

// SeekBar con puntos de marcador sobre el track — los marcadores guardados
// del vídeo se dibujan como puntos blancos a su fracción de duración.
public class MarkedSeekBar extends AppCompatSeekBar {

    private final List<Float> markers = new ArrayList<>();
    private final Paint markerPaint = new Paint(Paint.ANTI_ALIAS_FLAG);

    public MarkedSeekBar(Context context) {
        super(context);
        init();
    }

    public MarkedSeekBar(Context context, AttributeSet attrs) {
        super(context, attrs);
        init();
    }

    public MarkedSeekBar(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
        init();
    }

    private void init() {
        markerPaint.setColor(0xFFFFFFFF);
        markerPaint.setStyle(Paint.Style.FILL);
    }

    public void setMarkers(List<Float> fractions) {
        markers.clear();
        if (fractions != null) markers.addAll(fractions);
        invalidate();
    }

    public void addMarker(float fraction) {
        markers.add(fraction);
        invalidate();
    }

    @Override
    protected synchronized void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        if (markers.isEmpty()) return;
        int left = getPaddingLeft() + getThumbOffset();
        int right = getWidth() - getPaddingRight() - getThumbOffset();
        if (right <= left) return;
        float cy = getHeight() / 2f;
        float r = getHeight() * 0.16f;
        for (float f : markers) {
            float x = left + Math.max(0f, Math.min(1f, f)) * (right - left);
            canvas.drawCircle(x, cy, r, markerPaint);
        }
    }
}
