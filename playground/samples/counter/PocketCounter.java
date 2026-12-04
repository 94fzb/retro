import javax.microedition.midlet.MIDlet;
import javax.microedition.lcdui.*;
import javax.microedition.rms.*;

/** An ordinary MIDlet utility, used to exercise Form/Command/RMS independently of games. */
public class PocketCounter extends MIDlet implements CommandListener {
    private int count;
    private RecordStore store;
    private StringItem value;
    private final Command add = new Command("+1", Command.OK, 1);
    private final Command reset = new Command("Reset", Command.SCREEN, 2);
    public void startApp() {
        try {
            store = RecordStore.openRecordStore("counter", true);
            if (store.getNumRecords() > 0) {
                byte[] b = store.getRecord(1);
                count = ((b[0] & 255) << 24) | ((b[1] & 255) << 16) | ((b[2] & 255) << 8) | (b[3] & 255);
            }
        } catch (RecordStoreException e) { count = 0; }
        Form form = new Form("Pocket Counter");
        form.append("A small tool for small things.");
        value = new StringItem("COUNT", String.valueOf(count));
        form.append(value);
        form.append("Saved on this device.\nClose and reopen to continue.");
        form.addCommand(add); form.addCommand(reset); form.setCommandListener(this);
        Display.getDisplay(this).setCurrent(form);
    }
    public void commandAction(Command c, Displayable d) {
        count = c == add ? count + 1 : 0;
        value.setText(String.valueOf(count));
        byte[] bytes = { (byte)(count >> 24), (byte)(count >> 16), (byte)(count >> 8), (byte)count };
        try {
            if (store.getNumRecords() == 0) store.addRecord(bytes, 0, bytes.length);
            else store.setRecord(1, bytes, 0, bytes.length);
        } catch (RecordStoreException e) { value.setText("Save failed"); }
    }
    public void pauseApp() { }
    public void destroyApp(boolean unconditional) { try { store.closeRecordStore(); } catch (Exception e) { } }
}
