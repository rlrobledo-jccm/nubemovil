package es.nubemovil.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;

/**
 * Servicio en primer plano mientras se calcula la nube: muestra el progreso en una notificación y
 * mantiene la CPU despierta (wake lock parcial) para que el cálculo siga con la pantalla apagada.
 */
public class ProcesoService extends Service {
    static final String CANAL = "proceso";
    static final String CANAL_FIN = "fin";
    static final int ID = 1, ID_FIN = 2;
    static final String EXTRA_TEXTO = "texto", EXTRA_FRAC = "frac";

    private PowerManager.WakeLock wake;

    static void canales(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CANAL, "Cálculo en curso", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("Progreso del cálculo de la nube de puntos");
        nm.createNotificationChannel(ch);
        NotificationChannel fin = new NotificationChannel(CANAL_FIN, "Cálculo terminado", NotificationManager.IMPORTANCE_DEFAULT);
        fin.setDescription("Aviso cuando la nube de puntos está lista");
        nm.createNotificationChannel(fin);
    }

    static PendingIntent abrirApp(Context c) {
        Intent i = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static Notification notificacion(Context c, String texto, double frac) {
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CANAL)
            .setSmallIcon(R.drawable.ic_stat_nube)
            .setContentTitle("Calculando la nube de puntos")
            .setContentText(texto)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(texto))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(abrirApp(c))
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE);
        if (frac >= 0) b.setProgress(1000, (int) Math.round(Math.min(1, frac) * 1000), false);
        else b.setProgress(0, 0, true);
        return b.build();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        canales(this);
        String texto = intent != null && intent.getStringExtra(EXTRA_TEXTO) != null ? intent.getStringExtra(EXTRA_TEXTO) : "Preparando…";
        double frac = intent != null ? intent.getDoubleExtra(EXTRA_FRAC, -1) : -1;
        Notification n = notificacion(this, texto, frac);
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(ID, n);
        if (wake == null) {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "nubemovil:proceso");
            wake.setReferenceCounted(false);
            wake.acquire(3 * 60 * 60 * 1000L); // tope de seguridad: 3 h
        }
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        if (wake != null && wake.isHeld()) wake.release();
        wake = null;
        super.onDestroy();
    }

    @Override
    public void onTimeout(int startId, int fgsType) { stopSelf(); }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
