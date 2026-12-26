"""Make a Web Push (VAPID) key for this platform: `uv run python -m scripts.vapid_keys`.

Prints the three environment lines. The API needs only VAPID_PUBLIC_KEY; the worker needs
VAPID_PRIVATE_KEY and VAPID_SUBJECT (give it the public key too, and it checks they belong
together). Keep the private key out of every other service. Changing the pair later means every
phone has to turn alerts on again.
"""

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from app.core.push import b64


def main() -> None:
    key = ec.generate_private_key(ec.SECP256R1())
    point = key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    number = key.private_numbers().private_value
    print(f"VAPID_PUBLIC_KEY={b64(point)}")
    print(f"VAPID_PRIVATE_KEY={b64(number.to_bytes(32))}")
    print("VAPID_SUBJECT=mailto:you@example.com")


if __name__ == "__main__":
    main()
