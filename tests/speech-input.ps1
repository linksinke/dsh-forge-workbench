param([switch]$CaptureProbe)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$sourcePath = Join-Path $PSScriptRoot '../src-tauri/src/speech_stream.ps1'
$source = Get-Content -LiteralPath $sourcePath -Raw
if ($source -notmatch "(?s)-TypeDefinition @'\r?\n(.*?)\r?\n'@") { throw 'helper_source_missing' }
Add-Type -AssemblyName System.Speech
Add-Type -ReferencedAssemblies System.Speech -TypeDefinition $Matches[1]
Add-Type -ReferencedAssemblies System.Speech -TypeDefinition @'
using System;
using System.IO;
using System.Speech.AudioFormat;
using System.Speech.Recognition;
using System.Threading;
public static class ForgeAudioPipeChecks {
  public static void Run(Type bufferType) {
    using (var stream = (Stream)Activator.CreateInstance(bufferType)) {
      var append = bufferType.GetMethod("Append"); var complete = bufferType.GetMethod("Complete");
      byte[] result = new byte[4]; int size = -1;
      var started = new ManualResetEvent(false);
      var reader = new Thread(() => { started.Set(); size = stream.Read(result, 0, 4); });
      reader.Start(); started.WaitOne();
      if (reader.Join(30)) throw new Exception("empty_pipe_returned_eof_before_stop");
      append.Invoke(stream, new object[] { new byte[] { 10, 20 } });
      append.Invoke(stream, new object[] { new byte[] { 30, 35 } });
      if (!reader.Join(1000) || size != 4 || result[2] != 30) throw new Exception("live_chunk_failed");
      append.Invoke(stream, new object[] { new byte[] { 40 } });
      complete.Invoke(stream, null);
      if (stream.Read(result, 0, 4) != 1 || result[0] != 40 || stream.Read(result, 0, 4) != 0) throw new Exception("stop_lost_audio_tail");
      started.Dispose();
    }
  }
  public static void RecognizeTail(Type bufferType, RecognizerInfo recognizer, byte[] bytes) {
    using (var stream = (Stream)Activator.CreateInstance(bufferType))
    using (var engine = new SpeechRecognitionEngine(recognizer))
    using (var done = new ManualResetEvent(false)) {
      var append = bufferType.GetMethod("Append"); var complete = bufferType.GetMethod("Complete");
      int characters = 0; Exception failure = null;
      engine.LoadGrammar(new DictationGrammar());
      engine.SetInputToAudioStream(stream, new SpeechAudioFormatInfo(16000, AudioBitsPerSample.Sixteen, AudioChannel.Mono));
      engine.SpeechRecognized += (s,e) => { characters += e.Result.Text.Length; };
      engine.RecognizeCompleted += (s,e) => { failure = e.Error; done.Set(); };
      engine.RecognizeAsync(RecognizeMode.Multiple);
      for (int at = 0; at < bytes.Length; at += 3200) {
        int length = Math.Min(3200, bytes.Length - at); byte[] chunk = new byte[length]; Buffer.BlockCopy(bytes, at, chunk, 0, length);
        append.Invoke(stream, new object[] { chunk });
      }
      complete.Invoke(stream, null);
      if (!done.WaitOne(8000)) { engine.RecognizeAsyncCancel(); throw new Exception("stream_completion_timeout"); }
      if (failure != null || characters == 0) throw new Exception("stream_tail_recognition_empty");
      Console.WriteLine("synthetic_stream_tail_ok; characters=" + characters);
    }
  }
}
'@
[ForgeAudioPipeChecks]::Run([ForgeAudioBuffer])
[Console]::WriteLine('blocking_read_and_stop_tail_ok')
if ($CaptureProbe) {
  $microphone = New-Object ForgeCommunicationsMicrophone
  try {
    Start-Sleep -Milliseconds 1500
    $microphone.Stop()
    $captureBuffer = New-Object byte[] 4096
    $capturedBytes = 0
    do { $size = $microphone.Audio.Read($captureBuffer, 0, $captureBuffer.Length); $capturedBytes += $size } while ($size -gt 0)
    if ($microphone.Failed -or $capturedBytes -eq 0) { throw ('communication_capture_empty; failed=' + $microphone.Failed + '; bytes=' + $capturedBytes) }
    [Console]::WriteLine('communication_capture_ok; role=' + $microphone.InputRole + '; bytes=' + $capturedBytes)
  } finally { $microphone.Dispose() }
  exit 0
}

# Generated test speech only: no microphone, speakers, user text or audio files.
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$recognizers = @([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | Where-Object { $_.Culture.Name -eq 'zh-CN' })
$voices = @($voice.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'zh-CN' })
if ($recognizers.Count -eq 0 -or $voices.Count -eq 0) { throw 'chinese_test_components_missing' }
$memory = New-Object System.IO.MemoryStream
$audio = New-Object ForgeAudioBuffer
$engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine($recognizers[0])
try {
  $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  $voice.SelectVoice($voices[0].VoiceInfo.Name)
  $voice.SetOutputToAudioStream($memory, $format)
  $voice.Speak('今天我们测试语音输入功能')
  [ForgeAudioPipeChecks]::RecognizeTail([ForgeAudioBuffer], $recognizers[0], $memory.ToArray())
  $audio.Append($memory.ToArray()); $audio.Complete()
  $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $engine.SetInputToAudioStream($audio, $format)
  $recognized = $engine.Recognize([TimeSpan]::FromSeconds(8))
  if ($null -eq $recognized -or $recognized.Text.Length -eq 0) { throw 'synthetic_pcm_recognition_empty' }
  [Console]::WriteLine('synthetic_pcm_recognition_ok; characters=' + $recognized.Text.Length)
} finally { $audio.Complete(); $engine.Dispose(); $audio.Dispose(); $memory.Dispose(); $voice.Dispose() }
