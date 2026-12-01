"""Isolated tests of genuine delivered versus absent, held or mismatched routes."""
import sqlite3
import tempfile
import unittest
from pathlib import Path
from receipt_observer import MAILBOX,inspect,handoff_key


class ReceiptTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.dir=Path(self.temp.name)
        self.mid='1aff998877665544'
        self.query=dict(job='mi_'+'a'*32,sha256='f'*64,messageId=self.mid)
        self.inc=sqlite3.connect(self.dir/'email-intake.sqlite3')
        self.out=sqlite3.connect(self.dir/'reports.sqlite3')
        self.addCleanup(self.inc.close)
        self.addCleanup(self.out.close)
        self.inc.executescript('CREATE TABLE messages(mailbox,message_id,thread_id,state);'
                               'CREATE TABLE card_lines(mailbox,msg_id,thread_id,kind,role);')
        self.out.execute('CREATE TABLE handoffs(key,sender,receiver,material,revision,state,dispatch_ref,expected_deliverable)')

    def line(self,role,kind):
        self.inc.execute('INSERT OR IGNORE INTO messages VALUES(?,?,?,?)',(MAILBOX,self.mid,self.mid,'done'))
        self.inc.execute('INSERT INTO card_lines VALUES(?,?,?,?,?)',(MAILBOX,self.mid,self.mid,kind,role))
        self.inc.commit()

    def delivery(self,role='AS',purpose='project_intake'):
        key=handoff_key(self.mid,role,purpose)
        mat='email:'+self.mid
        self.out.execute('INSERT INTO handoffs VALUES(?,?,?,?,?,?,?,?)',(key,'EMAIL',role,mat,1,'Dispatched',mat,purpose+' · expected output'))
        self.out.commit()
        return key

    def read(self):
        return inspect(self.dir,self.query)

    def test_pending_until_scan_and_receiving_handoff_align(self):
        self.assertEqual(self.read()['status'],'pending')
        self.line('AS','routed')
        self.assertEqual(self.read()['status'],'pending')
        key=self.delivery()
        result=self.read()
        self.assertEqual(result['status'],'routed')
        self.assertEqual(result['deliveryReceipts'][0]['handoff_key'],key)
        self.assertTrue(result['deliveryReceipts'][0]['verified'])
        self.assertEqual(result,self.read())
        self.out.execute("UPDATE handoffs SET key='wrong'");self.out.commit()
        self.assertEqual(self.read()['status'],'pending')

    def test_unmatched_review_and_failed_correlation(self):
        self.line(None,'not_routed')
        review=self.read()
        self.assertEqual(review['status'],'review')
        self.assertEqual(review['intakeReceipt'],dict(messageId=self.mid,threadId=self.mid,state='done',cardLineKinds=['not_routed']))
        self.delivery()
        self.assertEqual(self.read()['status'],'pending')
        self.out.execute('DELETE FROM handoffs');self.out.commit()
        self.inc.execute("UPDATE messages SET state='failed'");self.inc.commit()
        self.assertEqual(self.read()['status'],'pending')

    def test_all_roles_must_have_matching_dispatched_material(self):
        self.line('AS','routed');self.line('FINANCE','routed')
        self.delivery();self.assertEqual(self.read()['status'],'pending')
        self.delivery('FINANCE','invoice');self.assertEqual(len(self.read()['deliveryReceipts']),2)
        self.out.execute("UPDATE handoffs SET dispatch_ref='another' WHERE receiver='FINANCE'");self.out.commit()
        self.assertEqual(self.read()['status'],'pending')


if __name__=='__main__':unittest.main()
