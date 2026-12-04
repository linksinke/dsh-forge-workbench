param([switch]$ValidateOnly, [switch]$SelfTest, [switch]$ProbeInput)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
try {
  Add-Type -AssemblyName System.Speech
  Add-Type -ReferencedAssemblies System.Speech -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Speech.AudioFormat;
using System.Speech.Recognition;
using System.Threading;

// A bounded, in-memory PCM pipe. End-of-input drains the recorded tail before EOF.
public sealed class ForgeAudioBuffer : Stream {
  readonly Queue<byte[]> chunks = new Queue<byte[]>();
  readonly object gate = new object();
  int offset, buffered;
  long position;
  bool complete;
  public bool Overflowed { get; private set; }
  public void Append(byte[] bytes) {
    lock (gate) {
      if (complete || bytes.Length == 0) return;
      if (buffered + bytes.Length > 16000 * 2 * 65) { Overflowed = true; complete = true; Monitor.PulseAll(gate); return; }
      chunks.Enqueue(bytes); buffered += bytes.Length; Monitor.PulseAll(gate);
    }
  }
  public void Complete() { lock (gate) { complete = true; Monitor.PulseAll(gate); } }
  public override int Read(byte[] target, int start, int count) {
    if (target == null) throw new ArgumentNullException("target");
    if (start < 0 || count < 0 || start > target.Length - count) throw new ArgumentOutOfRangeException();
    if (count == 0) return 0;
    lock (gate) {
      int read = 0;
      while (read < count) {
        while (chunks.Count == 0 && !complete) Monitor.Wait(gate);
        if (chunks.Count == 0) break;
        byte[] chunk = chunks.Peek(); int size = Math.Min(count - read, chunk.Length - offset);
        Buffer.BlockCopy(chunk, offset, target, start + read, size); offset += size; buffered -= size; read += size;
        if (offset == chunk.Length) { chunks.Dequeue(); offset = 0; }
      }
      position += read; return read;
    }
  }
  protected override void Dispose(bool disposing) { Complete(); base.Dispose(disposing); }
  public override bool CanRead { get { return true; } }
  public override bool CanSeek { get { return false; } }
  public override bool CanWrite { get { return false; } }
  // System.Speech's COM wrapper inspects Length and Position even for live input.
  public override long Length { get { return -1; } }
  public override long Position { get { lock (gate) { return position; } } set { throw new NotSupportedException(); } }
  public override void Flush() { }
  public override long Seek(long offset, SeekOrigin origin) {
    lock (gate) {
      if ((origin == SeekOrigin.Current && offset == 0) || (origin == SeekOrigin.Begin && offset == position)) return position;
      throw new NotSupportedException();
    }
  }
  public override void SetLength(long value) { throw new NotSupportedException(); }
  public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
}

public sealed class ForgeCommunicationsMicrophone : IDisposable {
  [StructLayout(LayoutKind.Sequential, Pack = 2)] struct Format {
    public ushort tag, channels; public uint samples, bytes; public ushort align, bits, extra;
  }
  [StructLayout(LayoutKind.Sequential)] struct Header {
    public IntPtr data; public uint length, recorded; public UIntPtr user;
    public uint flags, loops; public IntPtr next; public UIntPtr reserved;
  }
  [DllImport("winmm.dll")] static extern uint waveInOpen(out IntPtr handle, uint device, ref Format format, IntPtr notification, UIntPtr instance, uint flags);
  [DllImport("winmm.dll")] static extern uint waveInPrepareHeader(IntPtr handle, IntPtr header, uint size);
  [DllImport("winmm.dll")] static extern uint waveInUnprepareHeader(IntPtr handle, IntPtr header, uint size);
  [DllImport("winmm.dll")] static extern uint waveInAddBuffer(IntPtr handle, IntPtr header, uint size);
  [DllImport("winmm.dll")] static extern uint waveInStart(IntPtr handle);
  [DllImport("winmm.dll")] static extern uint waveInReset(IntPtr handle);
  [DllImport("winmm.dll")] static extern uint waveInClose(IntPtr handle);
  readonly List<IntPtr> headers = new List<IntPtr>();
  readonly List<IntPtr> data = new List<IntPtr>();
  readonly object stopGate = new object();
  readonly object buffersGate = new object();
  readonly AutoResetEvent notification = new AutoResetEvent(false);
  Thread reader;
  int nextBuffer;
  IntPtr handle;
  volatile bool running;
  public readonly ForgeAudioBuffer Audio = new ForgeAudioBuffer();
  public string InputRole { get; private set; }
  public bool Failed { get; private set; }
  static Format Pcm() { return new Format { tag = 1, channels = 1, samples = 16000, bytes = 32000, align = 2, bits = 16 }; }
  static uint Open(out IntPtr handle, IntPtr notification, bool query, out string role) {
    Format format = Pcm(); role = "communications";
    // WAVE_MAPPER + WAVE_MAPPED_DEFAULT_COMMUNICATION_DEVICE: follow the headset
    // chosen for calls, without changing any Windows default-device setting.
    uint result = waveInOpen(out handle, UInt32.MaxValue, ref format, notification, UIntPtr.Zero, (query ? 1u : 0x50000u) | 0x10u);
    if (result == 2 || result == 6) {
      role = "multimedia-fallback";
      result = waveInOpen(out handle, UInt32.MaxValue, ref format, notification, UIntPtr.Zero, query ? 1u : 0x50000u);
    }
    return result;
  }
  public static string Probe() {
    IntPtr unused; string role; uint result = Open(out unused, IntPtr.Zero, true, out role);
    if (result != 0) throw new IOException("microphone_failed");
    return role;
  }
  public ForgeCommunicationsMicrophone() {
    string role; uint result = Open(out handle, notification.SafeWaitHandle.DangerousGetHandle(), false, out role); InputRole = role;
    if (result != 0) { notification.Dispose(); throw new IOException("microphone_failed"); }
    try {
      for (int i = 0; i < 6; i++) {
        IntPtr bytes = Marshal.AllocHGlobal(3200); data.Add(bytes);
        IntPtr pointer = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Header))); headers.Add(pointer);
        Marshal.StructureToPtr(new Header { data = bytes, length = 3200 }, pointer, false);
        Check(waveInPrepareHeader(handle, pointer, (uint)Marshal.SizeOf(typeof(Header))));
        Check(waveInAddBuffer(handle, pointer, (uint)Marshal.SizeOf(typeof(Header))));
      }
      running = true; Check(waveInStart(handle));
      reader = new Thread(ReadAudio); reader.IsBackground = true; reader.Start();
    } catch { Dispose(); throw; }
  }
  static void Check(uint result) { if (result != 0) throw new IOException("microphone_failed"); }
  void DrainBuffers() {
    for (int i = 0; i < headers.Count; i++) {
      IntPtr pointer = headers[nextBuffer];
      Header header = (Header)Marshal.PtrToStructure(pointer, typeof(Header));
      if ((header.flags & 1) == 0) break; // WHDR_DONE; preserve capture order after ring wrap.
      if (header.recorded > 0) {
        byte[] bytes = new byte[header.recorded]; Marshal.Copy(header.data, bytes, 0, bytes.Length); Audio.Append(bytes);
      }
      if (running) Check(waveInAddBuffer(handle, pointer, (uint)Marshal.SizeOf(typeof(Header))));
      else { header.recorded = 0; header.flags &= ~1u; Marshal.StructureToPtr(header, pointer, false); }
      nextBuffer = (nextBuffer + 1) % headers.Count;
    }
  }
  void ReadAudio() {
    try {
      while (true) {
        notification.WaitOne(200);
        lock (buffersGate) { DrainBuffers(); if (!running) break; }
      }
    } catch { Failed = true; Audio.Complete(); }
  }
  public void Stop() {
    lock (stopGate) {
      if (!running) return;
      lock (buffersGate) {
        running = false;
        // Reset returns outstanding buffers, including the final partial buffer.
        if (waveInReset(handle) != 0) Failed = true;
      }
      notification.Set(); if (reader != null) reader.Join();
      Audio.Complete();
    }
  }
  public void Dispose() {
    Stop(); Audio.Complete();
    if (handle != IntPtr.Zero) {
      waveInReset(handle);
      foreach (IntPtr pointer in headers) waveInUnprepareHeader(handle, pointer, (uint)Marshal.SizeOf(typeof(Header)));
      waveInClose(handle); handle = IntPtr.Zero;
    }
    foreach (IntPtr pointer in headers) Marshal.FreeHGlobal(pointer); headers.Clear();
    foreach (IntPtr pointer in data) Marshal.FreeHGlobal(pointer); data.Clear();
    Audio.Dispose(); notification.Dispose();
  }
}

public static class ForgeDictation {
  static readonly object Gate = new object();
  static void Emit(string kind, string text) {
    string escaped = (text ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n").Replace("\t", "\\t");
    lock (Gate) { Console.WriteLine("{\"kind\":\"" + kind + "\",\"text\":\"" + escaped + "\"}"); Console.Out.Flush(); }
  }
  public static int Run() {
    string stage = "recognizer";
    try {
      RecognizerInfo info = null;
      foreach (var candidate in SpeechRecognitionEngine.InstalledRecognizers())
        if (candidate.Culture.Name == "zh-CN") { info = candidate; break; }
      if (info == null) { Emit("error", "recognizer_missing"); return 3; }
      using (var engine = new SpeechRecognitionEngine(info))
      using (var done = new ManualResetEvent(false)) {
        stage = "grammar";
        engine.LoadGrammar(new DictationGrammar());
        engine.InitialSilenceTimeout = TimeSpan.FromSeconds(10);
        engine.BabbleTimeout = TimeSpan.FromSeconds(8);
        engine.EndSilenceTimeout = TimeSpan.FromMilliseconds(550);
        stage = "microphone";
        using (var microphone = new ForgeCommunicationsMicrophone()) {
        engine.SetInputToAudioStream(microphone.Audio, new SpeechAudioFormatInfo(16000, AudioBitsPerSample.Sixteen, AudioChannel.Mono));
        engine.SpeechHypothesized += (s,e) => Emit("partial", e.Result.Text);
        engine.SpeechRecognized += (s,e) => Emit("final", e.Result.Text);
        engine.RecognizeCompleted += (s,e) => { if (e.Error != null) Emit("error", "recognition_failed"); done.Set(); };
        stage = "recognition";
        engine.RecognizeAsync(RecognizeMode.Multiple);
        Emit("ready", "");
        var stop = new Thread(() => { try { Console.ReadLine(); microphone.Stop(); } catch { } });
        stop.IsBackground = true; stop.Start();
        if (!done.WaitOne(TimeSpan.FromSeconds(60))) {
          microphone.Stop();
          if (!done.WaitOne(TimeSpan.FromSeconds(3))) {
            engine.RecognizeAsyncCancel(); done.WaitOne(TimeSpan.FromSeconds(1));
            Emit("error", "recognition_failed"); return 4;
          }
        }
        if (microphone.Failed || microphone.Audio.Overflowed) { Emit("error", "microphone_failed"); return 4; }
        Emit("done", "");
        }
      }
      return 0;
    } catch (UnauthorizedAccessException) { Emit("error", "microphone_denied"); return 4; }
    catch { Emit("error", stage + "_failed"); return 4; }
  }
}
'@
  if ($ValidateOnly) { [Console]::WriteLine('stream_helper_ok'); exit 0 }
  if ($ProbeInput) { [Console]::WriteLine('input_role=' + [ForgeCommunicationsMicrophone]::Probe()); exit 0 }
  if ($SelfTest) {
    $audio = New-Object ForgeAudioBuffer
    $audio.Append([byte[]](1,2,3)); $audio.Append([byte[]](4,5)); $audio.Complete()
    $target = New-Object byte[] 8
    $first = $audio.Read($target, 1, 2); $second = $audio.Read($target, 3, 4); $end = $audio.Read($target, 0, 1)
    if ($first -ne 2 -or $second -ne 3 -or $end -ne 0 -or ($target[1..5] -join ',') -ne '1,2,3,4,5') { throw 'audio_tail_failed' }
    $audio.Dispose()
    $bounded = New-Object ForgeAudioBuffer; $bounded.Append((New-Object byte[] 2080001))
    if (!$bounded.Overflowed -or $bounded.Read($target, 0, 1) -ne 0) { throw 'audio_bound_failed' }
    $bounded.Dispose()
    [Console]::WriteLine('audio_buffer_ok'); exit 0
  }
  exit ([ForgeDictation]::Run())
} catch { [Console]::WriteLine('{"kind":"error","text":"bootstrap_failed"}'); exit 5 }
