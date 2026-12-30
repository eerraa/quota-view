"""현재 Windows 사용자 전용 일반 자격 증명. 경로가 다른 설치와 테스트는 별도 공간을 쓴다."""
import ctypes as ct
from ctypes import wintypes as w
import hashlib
import os


class Credential(ct.Structure):
    _fields_ = [
        ('Flags', w.DWORD), ('Type', w.DWORD), ('TargetName', w.LPWSTR),
        ('Comment', w.LPWSTR), ('LastWritten', w.FILETIME),
        ('CredentialBlobSize', w.DWORD), ('CredentialBlob', ct.c_void_p),
        ('Persist', w.DWORD), ('AttributeCount', w.DWORD), ('Attributes', ct.c_void_p),
        ('TargetAlias', w.LPWSTR), ('UserName', w.LPWSTR),
    ]


class Vault:
    def __init__(self, home):
        namespace = hashlib.sha256(os.path.normcase(str(home.resolve())).encode()).hexdigest()[:20]
        self.prefix = 'QuotaView/OpenAI/' + namespace + '/'
        api = ct.WinDLL('Advapi32.dll', use_last_error=True)
        ptr = ct.POINTER(Credential)
        self._read = api.CredReadW
        self._read.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, ct.POINTER(ptr)]
        self._write = api.CredWriteW
        self._write.argtypes = [ptr, w.DWORD]
        self._delete = api.CredDeleteW
        self._delete.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD]
        self._free = api.CredFree
        self._free.argtypes = [ct.c_void_p]
        self._free.restype = None

    def _get(self, slot, describe):
        ptr = ct.POINTER(Credential)()
        if not self._read(self.prefix + str(slot), 1, 0, ct.byref(ptr)):
            if ct.get_last_error() == 1168:
                return None
            raise OSError()
        try:
            obj = ptr.contents
            if describe:
                # 다른 프로그램이 바꾼 설명은 내보내지 않는다.
                tag, _, text = (obj.Comment or '').partition('\n')
                timestamp = obj.LastWritten.dwHighDateTime << 32 | obj.LastWritten.dwLowDateTime
                return text if tag == 'QuotaView' else '', str(timestamp)
            return ct.string_at(obj.CredentialBlob, obj.CredentialBlobSize).decode('utf-16-le')
        finally:
            self._free(ptr)

    def read(self, slot):
        return self._get(slot, False)

    def describe(self, slot):
        return self._get(slot, True)

    def annotate(self, slot, note):
        # CRED_PRESERVE_CREDENTIAL_BLOB으로 키를 읽거나 다시 입력하지 않고 메모만 수정한다.
        item = Credential(Type=1, TargetName=self.prefix + str(slot), Persist=2,
                          UserName='QuotaView', Comment='QuotaView\n' + note)
        if not self._write(ct.byref(item), 1):
            raise OSError()

    def write(self, slot, value, note=''):
        buf = ct.create_string_buffer(value.encode('utf-16-le'))
        try:
            item = Credential(Type=1, TargetName=self.prefix + str(slot), Persist=2,
                              UserName='QuotaView', Comment='QuotaView\n' + note,
                              CredentialBlob=ct.addressof(buf),
                              CredentialBlobSize=ct.sizeof(buf)-1)
            if not self._write(ct.byref(item), 0):
                raise OSError()
        finally:
            ct.memset(ct.addressof(buf), 0, ct.sizeof(buf))

    def delete(self, slot):
        if not self._delete(self.prefix + str(slot), 1, 0) and ct.get_last_error() != 1168:
            raise OSError()
