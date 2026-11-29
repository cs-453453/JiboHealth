"""Read a paired cuff using BEnch's Bluetopia GATT client on Jibo."""

from __future__ import print_function

import errno
import json
import os
import pty
import re
import select
import signal
import subprocess
import time

CLIENT = '/usr/local/BluetopiaPM/bin/LinuxGATM_CLT'
CONFIG = '/etc/jibo-health-cuff.json'


def target(filename):
    with open(filename) as stream:
        config = json.load(stream)
    address = config['address'].replace(':', '').upper()
    measurement = int(config['measurement_handle'], 0)
    cccd = int(config['cccd_handle'], 0)
    if not re.match(r'\A[0-9A-F]{12}\Z', address) or not 0 < measurement < cccd <= 65535:
        raise ValueError('invalid cuff configuration')
    return address, measurement, cccd


class Client(object):
    def __init__(self, executable):
        self.terminal, endpoint = pty.openpty()
        try:
            self.process = subprocess.Popen([executable], stdin=endpoint, stdout=endpoint,
                                            stderr=endpoint, close_fds=True)
        except OSError:
            os.close(self.terminal)
            raise
        finally:
            os.close(endpoint)
        self.pending = ''

    def send(self, command):
        os.write(self.terminal, (command + '\n').encode('ascii'))

    def wait(self, pattern, seconds):
        deadline = time.time() + seconds
        while time.time() < deadline:
            match = pattern.search(self.pending)
            if match:
                self.pending = self.pending[match.end():]
                return match
            if not select.select([self.terminal], [], [], max(0, deadline - time.time()))[0]:
                break
            try:
                chunk = os.read(self.terminal, 4096)
            except OSError as error:
                if error.errno == errno.EIO:
                    break
                raise
            if not chunk:
                break
            self.pending = (self.pending + chunk.decode('ascii', 'replace'))[-32768:]
        return None

    def command(self, command, result, seconds=8):
        self.send(command)
        return self.wait(re.compile(result, re.I), seconds)

    def close(self):
        try:
            self.send('Cleanup')
            self.send('Quit')
            for _ in range(10):
                if self.process.poll() is not None:
                    break
                time.sleep(0.1)
        except OSError:
            pass
        finally:
            if self.process.poll() is None:
                self.process.kill()
            self.process.wait()
            os.close(self.terminal)


def read(executable=CLIENT, filename=CONFIG):
    try:
        address, measurement, cccd = target(filename)
    except (IOError, KeyError, AttributeError, TypeError, ValueError):
        return 'configuration'
    if not os.access(executable, os.X_OK):
        return 'unavailable'

    peer = '[:-]?'.join(address[index:index + 2] for index in range(0, 12, 2))
    client = Client(executable)
    subscribed = False
    try:
        if not client.command('Initialize 1', r'BTPM_Initialize\(\) Success'):
            return 'unavailable'
        paired = client.command('QueryRemoteDeviceProperties ' + address + ' 1 0',
                                r'LE Paired State\s*:\s*(TRUE|FALSE|YES|NO)|Failure:')
        if not paired or not paired.group(1) or paired.group(1).upper() not in ('TRUE', 'YES'):
            return 'unpaired'
        if not client.command('RegisterGATMCallback', r'GATM_RegisterEventCallback\(\) Success'):
            return 'unavailable'

        client.send('ConnectWithRemoteDevice ' + address + ' 1')
        connected = client.wait(re.compile(r'GATT Connection\r?\n[^\n]*\n\s*Remote Address:\s*' + peer +
                                           r'(?![a-f0-9])', re.I), 12)
        if not connected:
            return 'connect'

        # The CCCD value 0x0002 enables indications for Blood Pressure Measurement.
        client.send('WriteValue %s 0x%04X 1 0200' % (address, cccd))
        subscribed = True
        frame = re.compile(
            r'GATT Handle Value Data\r?\n\s*Connection Type:[^\r\n]*\r?\n'
            r'\s*Remote Address:\s*' + peer + r'\s*\r?\n'
            r'\s*Type:\s*Indication\s*\r?\n'
            r'\s*Attribute Handle:\s*0x%04X[^\r\n]*\r?\n'
            r'\s*Value Length:\s*(\d+)\s*\r?\n'
            r'\s*Value:[ \t]*((?:[a-f0-9]{2}[ \t]*)+)\r?\n' % measurement, re.I)
        indication = client.wait(frame, 25)
        if not indication:
            return 'timeout'
        value = ''.join(indication.group(2).split())
        return value if len(value) == 2 * int(indication.group(1)) else 'invalid'
    finally:
        if subscribed:
            try:
                client.command('WriteValue %s 0x%04X 1 0000' % (address, cccd),
                               r'GATT Write Response Data|GATT Error Response Data', 2)
                client.send('DisconnectRemoteDevice ' + address + ' 1')
            except OSError:
                pass
        client.close()


if __name__ == '__main__':
    def cancel(_signal, _frame):
        raise KeyboardInterrupt()

    signal.signal(signal.SIGINT, cancel)
    try:
        print(read())
    except (IOError, KeyboardInterrupt):
        print('unavailable')
