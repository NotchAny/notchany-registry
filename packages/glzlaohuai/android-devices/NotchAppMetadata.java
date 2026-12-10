import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.os.Looper;
import android.os.Build;
import android.os.UserHandle;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.lang.reflect.Constructor;
import org.json.JSONArray;
import org.json.JSONObject;

public final class NotchAppMetadata {
    private static PackageManager packageManager(int userId) throws Exception {
        // A standalone adb shell process has no Application context.
        if (Looper.myLooper() == null) Looper.prepareMainLooper();
        Class<?> activityThread = Class.forName("android.app.ActivityThread");
        // Only construct the context; systemMain also initializes the system server's renderer.
        Constructor<?> constructor = activityThread.getDeclaredConstructor();
        constructor.setAccessible(true);
        Object thread = constructor.newInstance();
        Context context = (Context) activityThread.getMethod("getSystemContext").invoke(thread);
        if (userId != 0) {
            UserHandle user = (UserHandle) UserHandle.class.getConstructor(int.class).newInstance(userId);
            context = (Context) Context.class.getMethod("createContextAsUser", UserHandle.class, int.class)
                    .invoke(context, user, 0);
        }
        return context.getPackageManager();
    }

    private static String icon(ApplicationInfo info, PackageManager pm) throws PackageManager.NameNotFoundException {
        if (info.icon == 0) return null;
        Bitmap image = Bitmap.createBitmap(36, 36, Bitmap.Config.ARGB_8888);
        try {
            // Use the static resource so OEM live-icon hooks cannot run app code.
            Drawable drawable = pm.getResourcesForApplication(info).getDrawable(info.icon, null);
            if (drawable == null) return null;
            int w = Math.max(1, drawable.getIntrinsicWidth());
            int h = Math.max(1, drawable.getIntrinsicHeight());
            int width = Math.max(1, 36 * w / Math.max(w, h));
            int height = Math.max(1, 36 * h / Math.max(w, h));
            int x = (36 - width) / 2;
            int y = (36 - height) / 2;
            drawable.setBounds(x, y, x + width, y + height);
            drawable.draw(new Canvas(image));
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            if (!image.compress(Bitmap.CompressFormat.WEBP, 78, out)) return null;
            return Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
        } finally {
            image.recycle();
        }
    }

    private static JSONObject details(PackageManager pm, String name) throws Exception {
        PackageInfo pkg = pm.getPackageInfo(name, 0);
        ApplicationInfo app = pkg.applicationInfo;
        JSONObject data = new JSONObject()
                .put("version", pkg.versionName)
                .put("versionCode", Long.toString(Build.VERSION.SDK_INT >= 28 ? pkg.getLongVersionCode() : pkg.versionCode))
                .put("installedAt", pkg.firstInstallTime)
                .put("updatedAt", pkg.lastUpdateTime);
        if (app == null) return data;
        data.put("enabled", app.enabled)
                .put("targetSdk", app.targetSdkVersion);
        if (Build.VERSION.SDK_INT >= 24) data.put("minSdk", app.minSdkVersion);
        if (app.sourceDir != null && app.sourceDir.endsWith(".apk")) {
            long base = new File(app.sourceDir).length();
            long total = base;
            int count = 1;
            boolean complete = base > 0;
            if (app.splitSourceDirs != null) {
                for (String path : app.splitSourceDirs) {
                    long size = new File(path).length();
                    total += size;
                    complete &= size > 0;
                    count++;
                }
            }
            data.put("apkCount", count);
            if (complete) data.put("apkBytes", total);
        }
        return data;
    }

    public static void main(String[] args) {
        try {
            PackageManager pm = packageManager(Integer.parseInt(args[0]));
            if (args.length == 2) System.out.println(details(pm, args[1]));
            else list(pm);
        } catch (Exception e) {
            System.err.println(e);
            System.exit(1);
        }
        System.exit(0);
    }

    private static void list(PackageManager pm) {
        for (ApplicationInfo info : pm.getInstalledApplications(0)) {
            String name = info.packageName;
            String label = name;
            String icon = null;
            try {
                CharSequence text = info.loadLabel(pm);
                if (text != null && text.length() > 0) {
                    label = text.subSequence(0, Math.min(text.length(), 160)).toString();
                }
            } catch (RuntimeException ignored) {}
            try {
                icon = icon(info, pm);
            } catch (RuntimeException | PackageManager.NameNotFoundException ignored) {}
            System.out.println(new JSONArray().put(name).put(label).put(icon));
        }
    }
}
