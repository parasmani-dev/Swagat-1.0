"""Conservative PCM level adjustment for speech before transcription."""
from array import array
import sys


def normalize_speech_pcm(audio):
    """Raise quiet speech without clipping loud samples or amplifying silence."""
    if not audio or len(audio) % 2:
        return audio
    samples = array('h')
    samples.frombytes(audio)
    if sys.byteorder != 'little':
        samples.byteswap()
    peak = max(abs(sample) for sample in samples)
    # Keep near-silence untouched. Bound amplification to 4x and target a
    # conservative peak so dynamic differences between speakers are preserved.
    if peak < 80 or peak >= 12000:
        return audio
    gain = min(4.0, 12000 / peak)
    adjusted = array('h', (round(sample * gain) for sample in samples))
    if sys.byteorder != 'little':
        adjusted.byteswap()
    return adjusted.tobytes()
