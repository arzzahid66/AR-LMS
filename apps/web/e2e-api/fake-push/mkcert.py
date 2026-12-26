import datetime as dt, certifi, shutil
from cryptography import x509
from cryptography.x509.oid import NameOID
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
now = dt.datetime.now(dt.UTC)
def name(cn): return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, cn)])
ck = ec.generate_private_key(ec.SECP256R1()); sk = ec.generate_private_key(ec.SECP256R1())
def build(sub, iss, pub, ca):
    b = (x509.CertificateBuilder().subject_name(sub).issuer_name(iss).public_key(pub)
         .serial_number(x509.random_serial_number()).not_valid_before(now - dt.timedelta(days=1))
         .not_valid_after(now + dt.timedelta(days=5))
         .add_extension(x509.BasicConstraints(ca=ca, path_length=None), True)
         .add_extension(x509.SubjectKeyIdentifier.from_public_key(pub), False)
         .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ck.public_key()), False))
    if ca:
        b = b.add_extension(x509.KeyUsage(True,False,False,False,False,True,True,False,False), True)
    else:
        b = b.add_extension(x509.SubjectAlternativeName([x509.DNSName("fcm.googleapis.com")]), False)
    return b.sign(ck, hashes.SHA256())
ca = build(name("qa fake ca"), name("qa fake ca"), ck.public_key(), True)
leaf = build(name("fcm.googleapis.com"), name("qa fake ca"), sk.public_key(), False)
pem = serialization.Encoding.PEM
open("/out/cert.pem","wb").write(leaf.public_bytes(pem))
open("/out/key.pem","wb").write(sk.private_bytes(pem, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
open("/out/cacert.pem","wb").write(open(certifi.where(),"rb").read() + ca.public_bytes(pem))
print(certifi.where())
