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
import sys
import time

CLIENT = '/usr/local/BluetopiaPM/bin/LinuxGATM_CLT'
ADDRESS = r'(?:[0-9a-f]{2}[:-]?){5}[0-9a-f]{2}'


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


def initialize(client):
    return client.command('Initialize 1', r'BTPM_Initialize\(\) Success')


def discover(client):
    client.send('StartDeviceDiscovery 1 8')
    event = client.wait(re.compile(r'LE Device Discovery Stopped\.|DEVM_StartDevice(?:Discovery|Scan)\(\) Failure:[^\n]*'), 13)
    transcript = (event.string if event else client.pending)
    client.send('StopDeviceDiscovery 1')
    addresses = []
    for address in re.findall(r'^\s*BD_ADDR:\s*(' + ADDRESS + r')', transcript, re.I | re.M):
        address = re.sub('[:-]', '', address).upper()
        if address not in addresses:
            addresses.append(address)

    devices = []
    for address in addresses[:12]:
        report = client.command('QueryRemoteDeviceProperties ' + address + ' 1 0', r'LE Paired State[^\n]*', 1)
        if not report:
            continue
        name = re.search(r'Device Name:[ \t]*([^\r\n]+)', report.string)
        if not name or not re.search(r'OMRON|\bHEM[- _]?\d|\bBP[- _]?\d', name.group(1), re.I):
            continue
        label = re.sub(r'[^A-Za-z0-9 ._+()-]', '', name.group(1)).strip()[:36]
        devices.append({'address': address, 'name': label or 'Omron monitor'})
    return devices


def find_handles(transcript):
    service = characteristic = False
    measurement = descriptor = None
    for line in transcript.splitlines():
        if re.match(r'^\s*Service UUID', line, re.I):
            descriptor = None
            service = bool(re.search(r'(?:0x|\b)(?:0000)?1810\b', line, re.I))
            characteristic = False
        elif service and re.match(r'^\s*Characteristic UUID', line, re.I):
            characteristic = bool(re.search(r'(?:0x|\b)(?:0000)?2a35\b', line, re.I))
            measurement = None
            descriptor = None
        elif characteristic and re.match(r'^\s*Descriptor UUID', line, re.I):
            descriptor = bool(re.search(r'(?:0x|\b)(?:0000)?2902\b', line, re.I))
        elif characteristic:
            handle = re.match(r'^\s*(?:Value )?Handle:\s*0x([0-9a-f]+)', line, re.I)
            if handle and measurement is None and descriptor is None:
                measurement = int(handle.group(1), 16)
            elif handle and descriptor and measurement:
                cccd = int(handle.group(1), 16)
                if 0 < measurement < cccd <= 65535:
                    return {'measurement': measurement, 'cccd': cccd}
    return None


def pair(client, address):
    client.send('PairWithRemoteDevice ' + address + ' 1')
    client.wait(re.compile(r'Remote Device Pairing Status:[^\n]*|PairWithRemoteDevice\(\) Failure:[^\n]*', re.I), 12)
    report = client.command('QueryRemoteDeviceProperties ' + address + ' 1 0',
                            r'LE Paired State\s*:\s*(TRUE|FALSE|YES|NO)', 4)
    if not report or report.group(1).upper() not in ('TRUE', 'YES'):
        return 'unpaired'
    client.send('ConnectWithRemoteDevice ' + address + ' 1')
    try:
        client.wait(re.compile(r'GATT Connection\r?\n|ConnectWithRemoteDevice\(\) Failure', re.I), 6)
        client.send('QueryRemoteDeviceServices ' + address + ' 1 1')
        client.wait(re.compile(r'Remote Device .* Services Status:[^\n]*|QueryRemoteDeviceServices\(\) Failure:[^\n]*', re.I), 6)
        client.pending = ''
        report = client.command('QueryRemoteDeviceServices ' + address + ' 1 0 4096',
                                r'Number of Services:[\s\S]*?GATM>|QueryRemoteDeviceServices\(\) Failure:[^\n]*', 8)
        return find_handles(report.group(0)) if report else 'service'
    finally:
        client.send('DisconnectRemoteDevice ' + address + ' 1')


def read(address, measurement, cccd, executable=CLIENT):
    if not os.access(executable, os.X_OK):
        return 'unavailable'

    peer = '[:-]?'.join(address[index:index + 2] for index in range(0, 12, 2))
    client = Client(executable)
    subscribed = False
    try:
        if not initialize(client):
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
        mode = sys.argv[1]
        if mode == 'read':
            address = sys.argv[2]
            measurement, cccd = [int(value) for value in sys.argv[3:5]]
            if not re.match(r'\A[0-9A-F]{12}\Z', address) or not 0 < measurement < cccd <= 65535:
                raise ValueError('invalid target')
            print(read(address, measurement, cccd))
        else:
            client = Client(CLIENT)
            try:
                if not initialize(client):
                    result = 'unavailable'
                elif mode == 'scan':
                    result = discover(client)
                elif mode == 'pair' and re.match(r'\A[0-9A-F]{12}\Z', sys.argv[2]):
                    result = pair(client, sys.argv[2]) or 'service'
                else:
                    result = 'unavailable'
                print(json.dumps(result))
            finally:
                client.close()
    except (IOError, ValueError, IndexError, KeyboardInterrupt):
        print('unavailable')
