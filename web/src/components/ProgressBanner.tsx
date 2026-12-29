import { Button } from 'antd';
import { LoadingOutlined } from '@ant-design/icons';
import { AnimatePresence, motion } from 'motion/react';

export default function ProgressBanner({
  visible,
  text,
  onCancel,
  cancelling,
}: {
  visible: boolean;
  text: string;
  onCancel: () => void;
  /** A cancel request is in flight — keep it from being fired repeatedly. */
  cancelling: boolean;
}) {
  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          className="progress"
          initial={{ opacity: 0, y: -8, height: 0 }}
          animate={{ opacity: 1, y: 0, height: 'auto' }}
          exit={{ opacity: 0, y: -8, height: 0 }}
          transition={{ duration: 0.25 }}
        >
          <span className="progress__pulse">
            <LoadingOutlined />
          </span>
          <span className="progress__text" role="status" aria-live="polite">
            {text || '正在准备填写…'}
          </span>
          {/* The banner only exists while publishing, so cancelling is always
              available here — a separate canCancel flag was always true. */}
          <Button danger size="small" onClick={onCancel} loading={cancelling} disabled={cancelling}>
            {cancelling ? '取消中' : '取消'}
          </Button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
